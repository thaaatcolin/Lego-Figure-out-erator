import { find_part, is_available, parts, parts_of_kind } from "./catalog";
import { nearest_available_colour } from "./colour_match";
import { carried_groups, find_hits, group_transforms, is_near, is_rotation, reaches_below, surface_points, transform_point } from "./kinematics";
import type { GroupPoints, Occupancy } from "./kinematics";
import { empty_cell, hidden_cell, plate_height_mm, stud_pitch_mm } from "./types";
import type { Axis, Facing, JointKind, ModelJoint, Piece, VoxelGrid } from "./types";
import { for_each_neighbour } from "./voxelize";

type Cell = [number, number, number];

export interface Box {
  low: Cell;
  high: Cell;
}

/** One rigid group before the joints exist. */
export interface RigidGroup {
  grid: VoxelGrid;
  /** Exact extent of the source bodies in cells. */
  box: Box;
}

export interface RigJoint {
  name: string;
  kind: JointKind;
  axis: Axis;
  /** Group numbers. Joint n moves group n + 1. */
  parent: number;
  /** Known coordinates of the axis in cells. */
  centre: (number | undefined)[];
}

/** A joint part with a set position. */
export interface FixedPiece {
  /** `mounted_on` is an index in the list of fixed pieces. */
  piece: Piece;
  /** False for a part inside the hole of another part. */
  takes_cells: boolean;
}

export interface RiggedGrid {
  grids: VoxelGrid[];
  /** Per group: cells that must stay empty (1) and cells that need a square piece (2). */
  reserved: Uint8Array[];
  fixed: FixedPiece[];
  joints: ModelJoint[];
  notes: string[];
}

/** Cell states. A solid or smooth cell belongs to a joint, so nothing cuts it away. */
const normal = 0;
const solid = 1;
const air = 2;
/** The top of a smooth cell has no stud. Tiles and turntables use it. */
const smooth = 3;

const margin = 3;
const margin_top = 6;
/** A cut for free movement can take at most this share of a group. */
const cut_budget = { turntable: 0.03, hinge: 0.03, slide: 0.03, lift: 0.004 };
/** A small group can still lose this number of cells at a hinge or a lift. */
const smallest_cut = 14;
const smallest_turn = 15;
/** A long arm moves far in one step, so a large model gets smaller steps. */
const fine_steps_from_mm = 300;
const pin_height_plates = 1.75;
const rod_lengths = parts_of_kind("axle").sort((first, second) => parts[second].height - parts[first].height);

class JointFailure extends Error {
  constructor(readonly joint: number, reason: string) {
    super(reason);
  }
}

/** Build the joints. A joint that has no space becomes rigid, and a note says so. */
export function build_rig(groups: RigidGroup[], joints: RigJoint[]): RiggedGrid {
  const notes: string[] = [];
  let [current_groups, current_joints] = [groups, joints];
  for (;;) {
    try {
      const rig = new RigBuilder(current_groups, current_joints).build();
      rig.notes.unshift(...notes);
      return rig;
    } catch (error) {
      if (!(error instanceof JointFailure)) throw error;
      const { joint } = error;
      notes.push(`${current_joints[joint].name} does not move at this size: ${error.message}. A larger model gives it more space.`);
      ({ groups: current_groups, joints: current_joints } = fuse(current_groups, current_joints, joint));
    }
  }
}

/** Make the child of a joint a part of its parent. */
function fuse(groups: RigidGroup[], joints: RigJoint[], index: number): { groups: RigidGroup[]; joints: RigJoint[] } {
  const child = index + 1;
  const { parent } = joints[index];
  const target = groups[parent];
  const source = groups[child];
  const cells = Int16Array.from(target.grid.cells);
  const coverage = Uint8Array.from(target.grid.coverage);
  source.grid.cells.forEach((cell, at) => {
    if (cell === empty_cell || cells[at] !== empty_cell) return;
    cells[at] = cell;
    coverage[at] = source.grid.coverage[at];
  });
  const merged: RigidGroup = {
    grid: { ...target.grid, cells, coverage },
    box: {
      low: target.box.low.map((value, axis) => Math.min(value, source.box.low[axis])) as Cell,
      high: target.box.high.map((value, axis) => Math.max(value, source.box.high[axis])) as Cell,
    },
  };
  const renumber = (group: number) => (group === child ? parent : group > child ? group - 1 : group);
  return {
    groups: groups.map((group, number) => (number === parent ? merged : group)).filter((_, number) => number !== child),
    joints: joints.filter((_, number) => number !== index).map((joint) => ({ ...joint, parent: renumber(joint.parent) })),
  };
}

class RigBuilder {
  private readonly nx: number;
  private readonly ny: number;
  private readonly nz: number;
  private readonly layer: number;
  private readonly owner: Int8Array;
  private readonly colour: Int16Array;
  private readonly coverage: Uint8Array;
  private readonly state: Uint8Array;
  /** Joint that made a solid or smooth cell. */
  private readonly maker: Int8Array;
  private readonly boxes: Box[];
  private readonly sources: Uint8Array[];
  private readonly main_colours: number[];
  private readonly fixed: FixedPiece[] = [];
  private readonly made: (ModelJoint | undefined)[] = [];
  /** Largest travel that the joint parts allow. */
  private readonly limits: [number, number][] = [];
  private readonly notes: string[] = [];
  /** Degrees between two tested positions of a turning joint. */
  private readonly turn_step: number;

  constructor(groups: RigidGroup[], private readonly joints: RigJoint[]) {
    const { grid } = groups[0];
    this.nx = grid.nx + 2 * margin;
    this.ny = grid.ny + 2 * margin;
    this.nz = grid.nz + margin_top;
    this.layer = this.nx * this.ny;
    this.turn_step = Math.max(grid.nx * stud_pitch_mm, grid.ny * stud_pitch_mm, grid.nz * plate_height_mm) > fine_steps_from_mm ? 2.5 : 5;
    const count = this.layer * this.nz;
    this.owner = new Int8Array(count).fill(-1);
    this.colour = new Int16Array(count).fill(empty_cell);
    this.coverage = new Uint8Array(count);
    this.state = new Uint8Array(count);
    this.maker = new Int8Array(count).fill(-1);
    this.boxes = groups.map(({ box }) => ({
      low: [box.low[0] + margin, box.low[1] + margin, box.low[2]],
      high: [box.high[0] + margin, box.high[1] + margin, box.high[2]],
    }));
    this.sources = groups.map(({ grid: source }, group) => {
      const filled = new Uint8Array(count);
      for (let index = 0; index < source.cells.length; index++) {
        if (source.cells[index] === empty_cell) continue;
        const x = index % source.nx;
        const y = Math.floor(index / source.nx) % source.ny;
        const z = Math.floor(index / (source.nx * source.ny));
        const cell = this.at(x + margin, y + margin, z);
        filled[cell] = 1;
        // Two groups can claim one cell. The group that fills more of it wins.
        if (this.owner[cell] >= 0 && source.coverage[index] < this.coverage[cell]) continue;
        this.owner[cell] = group;
        this.colour[cell] = source.cells[index];
        this.coverage[cell] = source.coverage[index];
      }
      return filled;
    });
    this.main_colours = groups.map(({ grid: source }) => {
      const counts = new Map<number, number>();
      for (const cell of source.cells) if (cell >= 0) counts.set(cell, (counts.get(cell) ?? 0) + 1);
      return [...counts].sort((first, second) => second[1] - first[1])[0]?.[0] ?? 0;
    });
  }

  build(): RiggedGrid {
    this.joints.forEach((joint, index) => {
      if (!this.owner.includes(index + 1)) throw new JointFailure(index, "its bodies are too small");
      if (joint.kind === "turntable") this.make_turntable(index);
      else if (joint.kind === "hinge") this.make_hinge(index);
      else if (joint.kind === "slide") this.make_slide(index);
      else this.make_lift(index);
    });
    this.join_pieces_of_groups();
    this.joints.forEach((joint, index) => {
      if (joint.kind !== "slide") this.find_travel(index);
    });
    this.join_pieces_of_groups();
    return this.finish();
  }

  // ---------- Cells ----------

  private at(x: number, y: number, z: number): number {
    return x < 0 || y < 0 || z < 0 || x >= this.nx || y >= this.ny || z >= this.nz ? -1 : x + this.nx * y + this.layer * z;
  }

  private place_of(cell: number): Cell {
    return [cell % this.nx, Math.floor(cell / this.nx) % this.ny, Math.floor(cell / this.layer)];
  }

  private for_box([low_x, low_y, low_z]: Cell, [high_x, high_y, high_z]: Cell, visit: (cell: number, x: number, y: number, z: number) => void): void {
    for (let z = Math.max(0, low_z); z <= Math.min(this.nz - 1, high_z); z++)
      for (let y = Math.max(0, low_y); y <= Math.min(this.ny - 1, high_y); y++)
        for (let x = Math.max(0, low_x); x <= Math.min(this.nx - 1, high_x); x++) visit(this.at(x, y, z), x, y, z);
  }

  private clear(cell: number): void {
    this.owner[cell] = -1;
    this.colour[cell] = empty_cell;
    this.coverage[cell] = 0;
  }

  /** Give a box of cells to one group and protect it. */
  private fill_box(joint: number, group: number, low: Cell, high: Cell, state = solid): void {
    if (this.at(...low) < 0 || this.at(...high) < 0) throw new JointFailure(joint, "the joint parts do not fit");
    this.for_box(low, high, (cell) => {
      if (this.state[cell] !== normal && !(this.state[cell] === solid && this.owner[cell] === group)) throw new JointFailure(joint, "it is too close to the next joint");
      if (this.owner[cell] !== group || this.colour[cell] < 0) this.colour[cell] = this.main_colours[group];
      this.owner[cell] = group;
      this.coverage[cell] = 255;
      this.state[cell] = state;
      this.maker[cell] = joint;
    });
  }

  private make_air(cell: number): void {
    if (this.state[cell] !== normal) return;
    this.clear(cell);
    this.state[cell] = air;
  }

  private add_part(part: number, colour: number, group: number, [x, y, z]: Cell, [size_x, size_y]: [number, number], facing: Facing = 0, mounted_on = -1): number {
    const piece: Piece = { part, colour: nearest_available_colour(part, colour), x, y, z, size_x, size_y, size_z: parts[part].height, facing, mounted_on, group };
    return this.fixed.push({ piece, takes_cells: mounted_on < 0 }) - 1;
  }

  private overlap(first: number, second: number): Box {
    const [a, b] = [this.boxes[first], this.boxes[second]];
    const pick = (axis: number): [number, number] => {
      const low = Math.max(a.low[axis], b.low[axis]);
      const high = Math.min(a.high[axis], b.high[axis]);
      return low <= high ? [low, high] : [high, low];
    };
    const ranges = [0, 1, 2].map(pick);
    return { low: ranges.map(([low]) => low) as Cell, high: ranges.map(([, high]) => high) as Cell };
  }

  private centre_of(index: number): Cell {
    const { parent, centre } = this.joints[index];
    const { low, high } = this.overlap(parent, index + 1);
    return [0, 1, 2].map((axis) => {
      const known = centre[axis];
      return known === undefined ? (low[axis] + high[axis]) / 2 : known + (axis < 2 ? margin : 0);
    }) as Cell;
  }

  private occupancy(): Occupancy {
    const { nx, ny, nz, layer, owner, state } = this;
    const studs = new Uint8Array(owner.length);
    for (let cell = 0; cell < owner.length; cell++) {
      if (owner[cell] >= 0 && state[cell] !== smooth && (cell + layer >= owner.length || owner[cell + layer] !== owner[cell])) studs[cell] = 1;
    }
    return { nx, ny, nz, groups: owner, studs };
  }

  // ---------- Turntable: a 2 x 2 turntable plate between two layers ----------

  private make_turntable(index: number): void {
    const { name, kind, parent } = this.joints[index];
    const child = index + 1;
    const [centre_x, centre_y] = this.centre_of(index).map(Math.round);
    const overlap = this.overlap(parent, child);
    const level = Math.max(3, Math.min(this.nz - 4, Math.round((overlap.low[2] + overlap.high[2]) / 2)));
    // The child stays above the turntable. The parent stays below it, inside the circle that the child sweeps.
    let radius = 0;
    for (let cell = 0; cell < this.owner.length; cell++) {
      if (this.owner[cell] !== child) continue;
      const [x, y, z] = this.place_of(cell);
      if (z <= level) this.clear(cell);
      else if (z <= overlap.high[2] + 1) radius = Math.max(radius, Math.hypot(x + 0.5 - centre_x, y + 0.5 - centre_y) + 0.7);
    }
    for (let cell = level * this.layer; cell < this.owner.length; cell++) {
      if (this.owner[cell] !== parent || this.state[cell] !== normal) continue;
      const [x, y] = this.place_of(cell);
      if (Math.hypot(x + 0.5 - centre_x, y + 0.5 - centre_y) <= radius) this.clear(cell);
    }
    this.fill_box(index, parent, [centre_x - 2, centre_y - 2, level - 3], [centre_x + 1, centre_y + 1, level - 1]);
    this.fill_box(index, child, [centre_x - 2, centre_y - 2, level + 1], [centre_x + 1, centre_y + 1, level + 3]);
    this.fill_box(index, parent, [centre_x - 1, centre_y - 1, level], [centre_x, centre_y, level], smooth);
    const base = this.add_part(find_part("turntable_base", 2, 2), this.main_colours[parent], parent, [centre_x - 1, centre_y - 1, level], [2, 2]);
    const top = this.add_part(find_part("turntable_top", 2, 2), this.main_colours[child], child, [centre_x - 1, centre_y - 1, level], [2, 2], 0, base);
    this.add_support_tiles(index, parent, child, centre_x, centre_y, level);
    for (let cell = level * this.layer; cell < (level + 1) * this.layer; cell++) if (this.owner[cell + this.layer] === child) this.make_air(cell);
    this.made[index] = { name, kind, axis: "z", parent, child, centre_mm: this.to_mm([centre_x, centre_y, level]), low: 0, high: 0, step: this.turn_step, link: [base, top] };
    this.limits[index] = [-180, 180];
  }

  /** Smooth tiles in a ring carry the edge of the moving part, so that the turntable does not bend. */
  private add_support_tiles(index: number, parent: number, child: number, centre_x: number, centre_y: number, level: number): void {
    const tile = find_part("tile", 1, 1);
    const spots: { x: number; y: number; radius: number; sector: number }[] = [];
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const below = this.at(x, y, level - 1);
        if (this.owner[below] !== parent || this.owner[below + 2 * this.layer] !== child || this.state[below + this.layer] !== normal) continue;
        const [across, along] = [x + 0.5 - centre_x, y + 0.5 - centre_y];
        const radius = Math.hypot(across, along);
        if (radius > 1.9) spots.push({ x, y, radius, sector: Math.floor(((Math.atan2(along, across) + Math.PI) / (2 * Math.PI)) * 8) % 8 });
      }
    }
    // The ring must stay under the moving part, so every sector uses the reach of the shortest one.
    const reaches = [0, 1, 2, 3, 4, 5, 6, 7].map((sector) => Math.max(0, ...spots.filter((spot) => spot.sector === sector).map(({ radius }) => radius)));
    const reach = Math.min(...reaches.filter((radius) => radius > 0));
    for (let sector = 0; sector < 8; sector++) {
      const best = spots.filter((spot) => spot.sector === sector && spot.radius <= reach + 0.01).sort((first, second) => second.radius - first.radius)[0];
      if (!best) continue;
      this.fill_box(index, parent, [best.x, best.y, level - 1], [best.x, best.y, level - 1]);
      this.fill_box(index, parent, [best.x, best.y, level], [best.x, best.y, level], smooth);
      this.add_part(tile, this.main_colours[parent], parent, [best.x, best.y, level], [1, 1]);
    }
  }

  private to_mm([x, y, z]: Cell): [number, number, number] {
    return [x * stud_pitch_mm, y * stud_pitch_mm, z * plate_height_mm];
  }

  // ---------- Hinge: a friction pin through two bricks that stand side by side ----------

  private make_hinge(index: number): void {
    const { name, kind, axis, parent } = this.joints[index];
    if (axis === "z") throw new JointFailure(index, "a hinge needs a horizontal axis");
    const child = index + 1;
    const centre = this.centre_of(index);
    const [across, along] = axis === "x" ? [0, 1] : [1, 0];
    const cell_at = (slab: number, side: number, z: number) => (axis === "x" ? this.at(slab, side, z) : this.at(side, slab, z));
    const box_cell = (slab: number, side: number, z: number): Cell => (axis === "x" ? [slab, side, z] : [side, slab, z]);
    const seam = Math.round(centre[along]);
    const bottom = Math.max(3, 3 * Math.round((centre[2] - pin_height_plates) / 3));
    const pivot_z = bottom + pin_height_plates;
    const overlap = this.overlap(parent, child);
    const half_overlap = Math.min((overlap.high[along] - overlap.low[along]) / 2, ((overlap.high[2] - overlap.low[2]) / 2) * (plate_height_mm / stud_pitch_mm));
    const radius = Math.max(1.6, 1.15 * half_overlap);
    const slabs = across === 0 ? this.nx : this.ny;
    const reach = Math.ceil(radius);
    const in_disc: [number, number][] = [];
    for (let side = seam - reach; side < seam + reach; side++) {
      for (let z = Math.max(0, Math.floor(pivot_z - 2.5 * radius)); z <= Math.min(this.nz - 1, pivot_z + 2.5 * radius); z++) {
        if (Math.hypot(side + 0.5 - seam, ((z + 0.5 - pivot_z) * plate_height_mm) / stud_pitch_mm) <= radius) in_disc.push([side, z]);
      }
    }
    // Count what each slab of the disc holds, then find the plane that splits the two groups best.
    const count = (group: number) => Array.from({ length: slabs }, (_, slab) => in_disc.reduce((sum, [side, z]) => sum + (cell_at(slab, side, z) >= 0 ? this.sources[group][cell_at(slab, side, z)] : 0), 0));
    const [parent_count, child_count] = [count(parent), count(child)];
    const total = [...parent_count, ...child_count].reduce((sum, value) => sum + value, 0);
    let best = { score: -Infinity, plane: 0, side: 1 };
    for (let plane = 2; plane <= slabs - 2; plane++) {
      for (const side of [1, -1]) {
        const slab_sum = (counts: number[], positive: boolean) => (positive ? counts[plane] + counts[plane + 1] : counts[plane - 1] + counts[plane - 2]);
        const child_support = slab_sum(child_count, side > 0) / (2 * in_disc.length);
        const parent_support = slab_sum(parent_count, side < 0) / (2 * in_disc.length);
        let lost = 0;
        for (let slab = 0; slab < slabs; slab++) lost += slab >= plane === side > 0 ? parent_count[slab] : child_count[slab];
        const score = Math.min(child_support, parent_support) + 0.2 * (child_support + parent_support) - (0.8 * lost) / Math.max(1, total);
        if (score > best.score) best = { score, plane, side };
      }
    }
    if (total === 0) throw new JointFailure(index, "its bodies do not reach the joint");
    const { plane, side } = best;
    for (let slab = 0; slab < slabs; slab++) {
      const keeper = slab >= plane === side > 0 ? child : parent;
      const other = keeper === child ? parent : child;
      for (const [position, z] of in_disc) {
        const cell = cell_at(slab, position, z);
        if (cell < 0 || this.state[cell] !== normal || (this.owner[cell] !== other && this.owner[cell] !== keeper)) continue;
        if (this.owner[cell] === other) {
          this.clear(cell);
          if (!this.sources[keeper][cell]) continue;
          this.owner[cell] = keeper;
          this.colour[cell] = hidden_cell;
          this.coverage[cell] = 255;
        }
      }
    }
    const parent_slab = side > 0 ? plane - 1 : plane;
    const child_slab = side > 0 ? plane : plane - 1;
    const fill = (group: number, slab: number, step: number) => {
      const [first, second] = [slab, slab + step].sort((a, b) => a - b);
      this.fill_box(index, group, box_cell(first, seam - 1, bottom - 1), box_cell(second, seam, bottom + 3));
    };
    fill(parent, parent_slab, -side);
    fill(child, child_slab, side);
    const brick = find_part("pin_brick", 2, 1);
    const size: [number, number] = axis === "x" ? [1, 2] : [2, 1];
    const holder = this.add_part(brick, this.main_colours[parent], parent, box_cell(parent_slab, seam - 1, bottom), size);
    const mover = this.add_part(brick, this.main_colours[child], child, box_cell(child_slab, seam - 1, bottom), size);
    this.add_part(find_part("pin", 2, 2), 0, parent, box_cell(plane - 1, seam - 1, bottom), [2, 2], axis === "x" ? 0 : 1, holder);
    this.made[index] = { name, kind, axis, parent, child, centre_mm: this.to_mm(box_cell(plane, seam, pivot_z)), low: 0, high: 0, step: this.turn_step, link: [holder, mover] };
    this.limits[index] = [-180, 180];
  }

  // ---------- Slide: a keel that runs in a slot between smooth tiles ----------

  private make_slide(index: number): void {
    const { name, kind, axis, parent } = this.joints[index];
    if (axis === "z") throw new JointFailure(index, "a slide needs a horizontal direction");
    const child = index + 1;
    const [travel_axis, side_axis] = axis === "x" ? [0, 1] : [1, 0];
    const box_cell = (travel: number, side: number, z: number): Cell => (axis === "x" ? [travel, side, z] : [side, travel, z]);
    const level = Math.max(3, Math.round(this.boxes[child].low[2]));
    // Footprint of the lowest layers of the child.
    const low = [Infinity, Infinity];
    const high = [-Infinity, -Infinity];
    this.for_box([0, 0, level], [this.nx, this.ny, level + 1], (cell, x, y) => {
      if (this.owner[cell] !== child) return;
      [x, y].forEach((value, at) => {
        low[at] = Math.min(low[at], value);
        high[at] = Math.max(high[at], value);
      });
    });
    const length = high[travel_axis] - low[travel_axis] + 1;
    const width = high[side_axis] - low[side_axis] + 1;
    if (!(length >= 3 && width >= 4)) throw new JointFailure(index, "its bodies are too small for a slot");
    this.for_box([0, 0, 0], [this.nx, this.ny, level - 1], (cell) => {
      if (this.owner[cell] === child) this.clear(cell);
    });
    this.fill_box(index, child, box_cell(low[travel_axis], low[side_axis], level), box_cell(high[travel_axis], high[side_axis], level));
    this.made[index] = { name, kind, axis, parent, child, centre_mm: this.to_mm([low[0], low[1], level]), low: 0, high: 0, step: stud_pitch_mm, link: [0, 0] };

    // The parent must reach under the child over the whole travel.
    const reaches = (travel: number) => {
      const end = travel > 0 ? high[travel_axis] + travel : low[travel_axis] + travel;
      let filled = 0;
      for (let side = low[side_axis]; side <= high[side_axis]; side++) {
        const cell = this.at(...box_cell(end, side, level - 1));
        const under = this.at(...box_cell(end, side, level - 2));
        if (cell >= 0 && (this.owner[cell] === parent || this.owner[under] === parent)) filled++;
      }
      return filled >= width / 2;
    };
    const limit = Math.max(1, Math.floor(length / 2));
    let [back, forward] = [0, 0];
    while (back < limit && reaches(-back - 1)) back++;
    while (forward < limit && reaches(forward + 1)) forward++;
    this.limits[index] = [-back * stud_pitch_mm, forward * stud_pitch_mm];
    this.find_travel(index);
    back = Math.round(-this.made[index]!.low / stud_pitch_mm);
    forward = Math.round(this.made[index]!.high / stud_pitch_mm);

    const slot_side = Math.round((low[side_axis] + high[side_axis] + 1) / 2) - 1;
    const [keel_low, keel_high] = [low[travel_axis], high[travel_axis]];
    const is_slot = (side: number) => side === slot_side || side === slot_side + 1;
    const [area_low, area_high] = [keel_low - back, keel_high + forward];
    this.fill_box(index, parent, box_cell(area_low, low[side_axis], level - 3), box_cell(area_high, high[side_axis], level - 3));
    for (let travel = area_low; travel <= area_high; travel++) {
      for (let side = low[side_axis]; side <= high[side_axis]; side++) {
        const top = box_cell(travel, side, level - 1);
        const under = box_cell(travel, side, level - 2);
        if (!is_slot(side)) {
          this.fill_box(index, parent, under, under);
          this.fill_box(index, parent, top, top, smooth);
          continue;
        }
        this.fill_box(index, parent, under, under, smooth);
        if (travel >= keel_low && travel <= keel_high) this.fill_box(index, child, top, top);
        else {
          this.clear(this.at(...top));
          this.state[this.at(...top)] = air;
        }
      }
    }
    const colour = this.main_colours[parent];
    const first_tile = this.fixed.length;
    const cover = (side_low: number, side_high: number, z: number) => {
      if (side_low <= side_high) this.cover_with_tiles(parent, colour, box_cell(area_low, side_low, z), box_cell(area_high, side_high, z));
    };
    cover(slot_side, slot_side + 1, level - 2);
    cover(low[side_axis], slot_side - 1, level - 1);
    cover(slot_side + 2, high[side_axis], level - 1);
    this.made[index]!.link = [first_tile, -1];
  }

  private cover_with_tiles(group: number, colour: number, low: Cell, high: Cell): void {
    const covered = new Set<string>();
    const shapes = parts_of_kind("tile")
      .filter((part) => is_available(part, nearest_available_colour(find_part("tile", 1, 1), colour)))
      .flatMap((part) => [[part, parts[part].length, parts[part].width], [part, parts[part].width, parts[part].length]])
      .sort((first, second) => second[1] * second[2] - first[1] * first[2]);
    for (let y = low[1]; y <= high[1]; y++) {
      for (let x = low[0]; x <= high[0]; x++) {
        if (covered.has(`${x},${y}`)) continue;
        const [part, size_x, size_y] = shapes.find(([, size_x, size_y]) => {
          if (x + size_x - 1 > high[0] || y + size_y - 1 > high[1]) return false;
          for (let row = y; row < y + size_y; row++) for (let column = x; column < x + size_x; column++) if (covered.has(`${column},${row}`)) return false;
          return true;
        })!;
        for (let row = y; row < y + size_y; row++) for (let column = x; column < x + size_x; column++) covered.add(`${column},${row}`);
        this.add_part(part, colour, group, [x, y, low[2]], [size_x, size_y]);
      }
    }
  }

  // ---------- Lift: a vertical axle that guides two plates with holes ----------

  private make_lift(index: number): void {
    const { name, kind, parent } = this.joints[index];
    const child = index + 1;
    const box = this.boxes[child];
    const centre = this.centre_of(index);
    // Find the side of the child where the parent stands like a wall.
    const [child_low, child_high] = [Math.round(box.low[2]), Math.round(box.high[2]) - 1];
    const sides = ([0, 1, 2, 3] as Facing[]).map((facing) => {
      const along = facing % 2;
      const other = 1 - along;
      const is_positive = facing < 2;
      const face = Math.round(is_positive ? box.high[along] : box.low[along]);
      const slab = is_positive ? face : face - 1;
      const middle = Math.round(this.joints[index].centre[other] === undefined ? (box.low[other] + box.high[other]) / 2 : centre[other]);
      let wall = 0;
      for (let z = 0; z <= child_high; z++) {
        for (let side = middle - 2; side < middle + 2; side++) {
          for (const depth of [0, 1]) {
            const position = slab + (is_positive ? depth : -depth);
            const cell = along === 0 ? this.at(position, side, z) : this.at(side, position, z);
            if (cell >= 0 && this.owner[cell] === parent) wall++;
          }
        }
      }
      return { along, is_positive, face, middle, wall };
    });
    const { along, is_positive, face, middle, wall } = sides.sort((first, second) => second.wall - first.wall)[0];
    if (wall === 0) throw new JointFailure(index, "no wall stands beside it");
    // `depth` counts from the face: 0 and 1 are the two cells inside the child, -1 and -2 are inside the wall.
    const box_cell = (depth: number, side: number, z: number): Cell => {
      const position = is_positive ? face - 1 - depth : face + depth;
      return along === 0 ? [position, side, z] : [side, position, z];
    };
    const fill = (group: number, depths: [number, number], width: number, z_low: number, z_high: number, state = solid) => {
      const [first, second] = [box_cell(depths[0], middle - width, z_low), box_cell(depths[1], middle + width - 1, z_high)];
      this.fill_box(index, group, first.map((value, axis) => Math.min(value, second[axis])) as Cell, first.map((value, axis) => Math.max(value, second[axis])) as Cell, state);
    };
    const top_plate = child_high - 4;
    const rod = rod_lengths.find((part) => top_plate - (parts[part].height - 4) - 1 >= 3);
    if (rod === undefined) throw new JointFailure(index, "it is too low for a guide rod");
    const length = parts[rod].height;
    const anchor = top_plate - (length - 4);
    const travel = length - 16;
    // One plate of air leaves space for the studs of the upper guide.
    const [upper_guide, lower_guide] = [top_plate - 2, top_plate - 6];
    if (lower_guide - 2 < child_low) throw new JointFailure(index, "it is too low for two guide plates");

    // Open the shaft, then put the wall and the guides in place.
    for (let z = anchor - 1; z < this.nz; z++) {
      for (const depth of [0, 1]) for (const side of [middle - 1, middle]) {
        const cell = this.at(...box_cell(depth, side, z));
        if (cell >= 0) this.make_air(cell);
      }
    }
    const open = (z_low: number, z_high: number) => {
      for (let z = z_low; z <= z_high; z++) for (const depth of [0, 1]) for (const side of [middle - 1, middle]) this.state[this.at(...box_cell(depth, side, z))] = normal;
    };
    fill(parent, [-1, -2], 2, anchor - 3, top_plate + 2);
    open(anchor - 1, anchor + 2);
    fill(parent, [0, 1], 1, anchor - 1, anchor - 1);
    fill(parent, [0, 1], 1, anchor, anchor + 2, smooth);
    open(top_plate, top_plate);
    fill(parent, [0, 1], 1, top_plate, top_plate, smooth);
    fill(child, [2, 3], 1, lower_guide - 2, upper_guide + 2);
    for (const guide of [lower_guide, upper_guide]) {
      open(guide, guide);
      fill(child, [0, 1], 1, guide, guide, smooth);
    }
    const plate_size: [number, number] = along === 0 ? [4, 2] : [2, 4];
    const corner = (first_depth: number, last_depth: number, z: number): Cell => {
      const [first, second] = [box_cell(first_depth, middle - 1, z), box_cell(last_depth, middle, z)];
      return [Math.min(first[0], second[0]), Math.min(first[1], second[1]), z];
    };
    const wall_colour = this.main_colours[parent];
    this.add_part(find_part("plate", 4, 2), wall_colour, parent, corner(-2, 1, anchor - 1), plate_size);
    const cup = this.add_part(find_part("round_brick", 2, 2), wall_colour, parent, corner(0, 1, anchor), [2, 2]);
    const axle = this.add_part(rod, 0, parent, corner(0, 1, anchor), [2, 2], 0, cup);
    const holed = find_part("holed_plate", 4, 2);
    this.add_part(find_part("bush", 2, 2), 2, child, corner(0, 1, lower_guide - 3), [2, 2], 0, axle);
    const guides = [lower_guide, upper_guide].map((z) => this.add_part(holed, this.main_colours[child], child, corner(0, 3, z), plate_size));
    this.add_part(holed, wall_colour, parent, corner(-2, 1, top_plate), plate_size);
    this.add_part(find_part("bush", 2, 2), 2, parent, corner(0, 1, top_plate + 1), [2, 2], 1, axle);
    this.made[index] = {
      name, kind, axis: "z", parent, child, centre_mm: this.to_mm(corner(0, 1, anchor)), low: 0, high: 0, step: plate_height_mm, link: [axle, guides[0]],
    };
    this.limits[index] = [-travel * plate_height_mm, 0];
  }

  // ---------- Travel ----------

  /** Find how far a joint moves. Small cuts in the way are allowed. */
  private find_travel(index: number): void {
    const joint = this.made[index]!;
    const motions = this.made.filter((item): item is ModelJoint => item !== undefined);
    const at = motions.indexOf(joint);
    const carried = carried_groups(motions, at);
    const still = this.boxes.map((_, group) => group).filter((group) => !carried.has(group));
    const world = this.occupancy();
    const targets = this.boxes.map((_, group) => surface_points(world, group));
    const movers = [...carried].map((group) => ({ group, points: targets[group] }));
    const sizes = this.boxes.map(() => 0);
    for (const group of this.owner) if (group >= 0) sizes[group]++;
    const budgets = sizes.map((size) => {
      const share = size * cut_budget[joint.kind];
      return joint.kind === "turntable" ? share : Math.max(share, Math.min(smallest_cut, 0.12 * size));
    });

    const try_value = (value: number, is_rest: boolean): boolean => {
      const values = motions.map((_, number) => (number === at ? value : 0));
      const transform = group_transforms(motions, values)[joint.child];
      const cuts = new Set<number>();
      let is_stuck = false;
      for (const { group, points } of movers) {
        if (!is_rest && reaches_below(points, transform, -0.2)) return false;
        for (const other of still) {
          find_hits(world, points, transform, other, targets[other], group_transforms(motions, [])[0], (own, hit) => {
            // Skip cells that an earlier position cut away.
            if (this.owner[own] !== group || this.owner[hit] !== other) return;
            if (this.state[hit] === normal) cuts.add(hit);
            else if (this.state[own] === normal) cuts.add(own);
            else is_stuck = true;
            return is_stuck;
          });
        }
      }
      if (is_stuck) {
        if (is_rest) throw new JointFailure(index, "it is too close to the next joint");
        return false;
      }
      const costs = sizes.map(() => 0);
      for (const cell of cuts) costs[this.owner[cell]]++;
      if (!is_rest && costs.some((cost, group) => cost > budgets[group])) return false;
      costs.forEach((cost, group) => (budgets[group] -= is_rest ? 0 : cost));
      for (const cell of cuts) {
        this.clear(cell);
        // The cut opens the stud below.
        const below = cell - this.layer;
        if (below >= 0 && this.owner[below] >= 0 && this.state[below] !== smooth) world.studs[below] = 1;
      }
      return true;
    };
    try_value(0, true);
    const [lowest, highest] = this.limits[index];
    const open = { low: true, high: true };
    for (let distance = joint.step; open.low || open.high; distance += joint.step) {
      open.high &&= distance <= highest + 1e-6 && try_value(distance, false);
      open.low &&= -distance >= lowest - 1e-6 && try_value(-distance, false);
      if (open.high) joint.high = distance;
      if (open.low) joint.low = -distance;
    }
    if (joint.high - joint.low < (is_rotation(joint.kind) ? smallest_turn : joint.step)) throw new JointFailure(index, "other parts block it");
  }

  // ---------- Loose areas ----------

  /** Join the areas of each group. Small areas without a joint are removed. */
  private join_pieces_of_groups(): void {
    for (let group = 0; group < this.boxes.length; group++) {
      const labels = new Int32Array(this.owner.length).fill(-1);
      const areas: number[][] = [];
      for (let start = 0; start < this.owner.length; start++) {
        if (this.owner[start] !== group || labels[start] >= 0) continue;
        const area = [start];
        labels[start] = areas.length;
        for (let head = 0; head < area.length; head++) {
          for_each_neighbour(area[head], this.nx, this.ny, this.nz, (neighbour) => {
            if (this.owner[neighbour] !== group || labels[neighbour] >= 0) return;
            labels[neighbour] = areas.length;
            area.push(neighbour);
          });
        }
        areas.push(area);
      }
      if (areas.length < 2) continue;
      const total = areas.reduce((sum, area) => sum + area.length, 0);
      const main = areas.reduce((best, area, label) => (area.length > areas[best].length ? label : best), 0);
      const joined = new Set([main]);
      // The largest areas come first, so that a small one can hold to them.
      const others = areas.map((_, label) => label).filter((label) => label !== main).sort((first, second) => areas[second].length - areas[first].length);
      for (const label of others) {
        const joint_cell = areas[label].find((cell) => this.state[cell] === solid || this.state[cell] === smooth);
        const is_needed = joint_cell !== undefined || areas[label].length > 0.02 * total;
        const path = is_needed ? this.find_bridge(group, areas[label], labels, joined) : undefined;
        if (path) {
          for (const cell of path) {
            this.owner[cell] = group;
            this.colour[cell] = this.main_colours[group];
            this.coverage[cell] = 255;
            labels[cell] = main;
          }
          joined.add(label);
        } else if (joint_cell !== undefined) {
          throw new JointFailure(this.maker[joint_cell], "its parts do not reach the rest of the model");
        } else {
          for (const cell of areas[label]) this.clear(cell);
        }
      }
    }
  }

  /** Shortest path of empty cells to a joined area. */
  private find_bridge(group: number, area: number[], labels: Int32Array, joined: Set<number>): number[] | undefined {
    const longest = Math.max(6, Math.round(0.15 * Math.max(this.nx, this.ny)));
    const previous = new Map<number, number>(area.map((cell) => [cell, -1]));
    let front = area;
    for (let distance = 0; distance <= longest && front.length > 0; distance++) {
      const next: number[] = [];
      for (const cell of front) {
        let found = -1;
        for_each_neighbour(cell, this.nx, this.ny, this.nz, (neighbour) => {
          if (found >= 0 || previous.has(neighbour)) return;
          if (this.owner[neighbour] === group && joined.has(labels[neighbour])) found = cell;
          else if (this.owner[neighbour] < 0 && this.state[neighbour] === normal) {
            previous.set(neighbour, cell);
            next.push(neighbour);
          }
        });
        if (found < 0) continue;
        const path: number[] = [];
        for (let step = found; previous.get(step) !== -1; step = previous.get(step)!) path.push(step);
        return path;
      }
      front = next;
    }
    return undefined;
  }

  // ---------- Result ----------

  private finish(): RiggedGrid {
    this.show_cut_surfaces();
    const joints = this.made as ModelJoint[];
    // A bridge can stand in the way of a moving part, so empty cells near a moving part stay empty.
    const near_other = new Uint8Array(this.owner.length);
    const { nx, ny, nz } = this;
    const world = this.occupancy();
    const all_points = this.boxes.map((_, group) => surface_points(world, group));
    joints.forEach((joint, index) => {
      for (const group of carried_groups(joints, index)) {
        const { points } = all_points[group];
        for (let value = joint.low; value <= joint.high + 1e-6; value += joint.step) {
          const [xx, xy, xz, x0, yx, yy, yz, y0, zx, zy, zz, z0] = group_transforms(joints, joints.map((_, number) => (number === index ? value : 0)))[group];
          for (let at = 0; at < points.length; at += 3) {
            const [x, y, z] = [points[at], points[at + 1], points[at + 2]];
            const cell = this.at(
              Math.floor((xx * x + xy * y + xz * z + x0) / stud_pitch_mm), Math.floor((yx * x + yy * y + yz * z + y0) / stud_pitch_mm), Math.floor((zx * x + zy * y + zz * z + z0) / plate_height_mm),
            );
            if (cell >= 0) near_other[cell] = 1;
          }
        }
      }
    });
    const hits_when_moved = this.find_unsafe_growth(joints, world, all_points);
    const grids = this.boxes.map((_, group): VoxelGrid => {
      const cells = new Int16Array(this.owner.length).fill(empty_cell);
      const coverage = new Uint8Array(this.owner.length);
      for (let cell = 0; cell < cells.length; cell++) {
        if (this.owner[cell] !== group) continue;
        cells[cell] = this.colour[cell];
        coverage[cell] = this.coverage[cell];
      }
      return { nx, ny, nz, cells, coverage };
    });
    const reserved = grids.map((_, group) =>
      Uint8Array.from(this.owner, (owner, cell) => {
        if (owner === group) return this.state[cell] === normal ? 0 : 2;
        if (owner >= 0 || this.state[cell] === air || near_other[cell] || hits_when_moved[group].has(cell)) return 1;
        // A moving group can grow only where no other group is close.
        let is_close = false;
        for_each_neighbour(cell, nx, ny, nz, (neighbour) => (is_close ||= this.owner[neighbour] >= 0 && this.owner[neighbour] !== group));
        return is_close ? 1 : 0;
      }),
    );
    return { grids, reserved, fixed: this.fixed, joints, notes: this.notes };
  }

  /** Empty cells beside a moving group that would hit another group during the travel. A support piece must not use them. */
  private find_unsafe_growth(joints: ModelJoint[], world: Occupancy, all_points: GroupPoints[]): Set<number>[] {
    const unsafe = this.boxes.map(() => new Set<number>());
    joints.forEach((joint, index) => {
      const carried = carried_groups(joints, index);
      const obstacles = all_points.filter((_, group) => !carried.has(group));
      for (const group of carried) {
        const beside = new Set<number>();
        this.owner.forEach((owner, cell) => {
          if (owner === group) for_each_neighbour(cell, this.nx, this.ny, this.nz, (neighbour) => { if (this.owner[neighbour] < 0) beside.add(neighbour); });
        });
        for (let value = joint.low; value <= joint.high + 1e-6; value += joint.step) {
          const transform = group_transforms(joints, joints.map((_, number) => (number === index ? value : 0)))[group];
          for (const cell of beside) {
            if (unsafe[group].has(cell)) continue;
            const [cell_x, cell_y, cell_z] = this.place_of(cell);
            // No part of a cell is more than one block from its centre.
            const middle = transform_point(transform, this.to_mm([cell_x + 0.5, cell_y + 0.5, cell_z + 0.5]));
            if (!obstacles.some((points) => is_near(world, points, middle))) continue;
            for (let corner = 0; corner < 9; corner++) {
              // The last point is the centre of the cell.
              const share = (axis: number) => (corner === 8 ? 0.5 : (corner >> axis) & 1 ? 0.95 : 0.05);
              const [x, y, z] = transform_point(transform, this.to_mm([cell_x + share(0), cell_y + share(1), cell_z + share(2)]));
              const hit = this.at(Math.floor(x / stud_pitch_mm), Math.floor(y / stud_pitch_mm), Math.floor(z / plate_height_mm));
              if (hit < 0 || this.owner[hit] < 0 || carried.has(this.owner[hit])) continue;
              unsafe[group].add(cell);
              break;
            }
          }
        }
      }
    });
    return unsafe;
  }

  /** A cut opens cells that nobody saw before. Give them the colour of the nearest visible cell. */
  private show_cut_surfaces(): void {
    const front: number[] = [];
    const seen = new Uint8Array(this.owner.length);
    for (let cell = 0; cell < this.owner.length; cell++) {
      if (this.owner[cell] >= 0 && this.colour[cell] >= 0) {
        front.push(cell);
        seen[cell] = 1;
      }
    }
    const nearest = Int16Array.from(this.colour);
    for (let head = 0; head < front.length; head++) {
      const cell = front[head];
      for_each_neighbour(cell, this.nx, this.ny, this.nz, (neighbour) => {
        if (seen[neighbour] || this.owner[neighbour] !== this.owner[cell]) return;
        seen[neighbour] = 1;
        nearest[neighbour] = nearest[cell];
        front.push(neighbour);
      });
    }
    for (let cell = 0; cell < this.owner.length; cell++) {
      if (this.owner[cell] < 0 || this.colour[cell] >= 0) continue;
      let is_open = false;
      for_each_neighbour(cell, this.nx, this.ny, this.nz, (neighbour) => (is_open ||= this.owner[neighbour] !== this.owner[cell]));
      if (is_open) this.colour[cell] = nearest[cell] >= 0 ? nearest[cell] : this.main_colours[this.owner[cell]];
    }
  }
}
