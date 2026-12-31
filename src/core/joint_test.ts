import { is_available, is_inserted_part, parts, parts_of_kind, piece_mass } from "./catalog";
import { carried_groups, find_hits, group_transforms, is_rotation, reaches_below, surface_points, transform_point } from "./kinematics";
import type { GroupPoints, Occupancy, Transform } from "./kinematics";
import { has_stud } from "./layout";
import { plate_height_mm, stud_pitch_mm } from "./types";
import type { BrickModel, ModelJoint, Piece } from "./types";

/**
 * Assumed friction of one Technic friction pin in newton millimetres.
 * No published measurement was found, so this is a planning value.
 */
const pin_friction = 15;
const gravity = 0.0098;

export interface GroupLoad {
  group: number;
  mass: number;
  /** Mass times position in millimetres. */
  x: number;
  y: number;
  z: number;
}

export function group_loads({ pieces }: BrickModel): GroupLoad[] {
  const loads = new Map<number, GroupLoad>();
  for (const piece of pieces) {
    const load = loads.get(piece.group) ?? { group: piece.group, mass: 0, x: 0, y: 0, z: 0 };
    const mass = piece_mass(piece.part);
    load.mass += mass;
    load.x += mass * (piece.x + piece.size_x / 2) * stud_pitch_mm;
    load.y += mass * (piece.y + piece.size_y / 2) * stud_pitch_mm;
    load.z += mass * (piece.z + piece.size_z / 2) * plate_height_mm;
    loads.set(piece.group, load);
  }
  return [...loads.values()];
}

/** Rest position, each joint alone at each limit, and all combinations of the limits. */
export function extreme_positions(joints: ModelJoint[]): number[][] {
  let corners: number[][] = [[]];
  for (const { kind, low, high } of joints) {
    const values = is_rotation(kind) && high - low > 200 ? [low, (low + high) / 2, 0, high] : [low, 0, high];
    corners = corners.flatMap((corner) => [...new Set(values)].map((value) => [...corner, value]));
    if (corners.length > 4000) break;
  }
  return corners.map((corner) => joints.map((_, index) => corner[index] ?? 0));
}

/** The centre of mass of the whole model in every extreme position. */
export function mass_centres(loads: GroupLoad[], joints: ModelJoint[]): [number, number][] {
  const total = loads.reduce((sum, { mass }) => sum + mass, 0);
  return extreme_positions(joints).map((values) => {
    const transforms = group_transforms(joints, values);
    let [x, y] = [0, 0];
    for (const { group, mass, x: load_x, y: load_y, z: load_z } of loads) {
      if (mass === 0) continue;
      const [moved_x, moved_y] = transform_point(transforms[group], [load_x / mass, load_y / mass, load_z / mass]);
      x += mass * moved_x;
      y += mass * moved_y;
    }
    return [x / total, y / total];
  });
}

export function model_occupancy(model: BrickModel): Occupancy {
  const { nx, ny, nz } = model;
  const groups = new Int8Array(nx * ny * nz).fill(-1);
  const studs = new Uint8Array(groups.length);
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (const piece of model.pieces) {
    if (is_inserted_part(piece.part)) continue;
    for (let z = piece.z; z < piece.z + piece.size_z; z++)
      for (let y = piece.y; y < piece.y + piece.size_y; y++) for (let x = piece.x; x < piece.x + piece.size_x; x++) groups[at(x, y, z)] = piece.group;
  }
  for (const piece of model.pieces) {
    // Guide plates slide along the axle beside other parts of the shaft. Their studs stay inside it.
    if (is_inserted_part(piece.part) || piece.mounted_on >= 0) continue;
    const top = piece.z + piece.size_z;
    for (let y = piece.y; y < piece.y + piece.size_y; y++) {
      for (let x = piece.x; x < piece.x + piece.size_x; x++) {
        if (has_stud(piece, x, y) && (top >= nz || groups[at(x, y, top)] !== piece.group)) studs[at(x, y, top - 1)] = 1;
      }
    }
  }
  return { nx, ny, nz, groups, studs };
}

/** Reusable collision test for one model. */
export class CollisionTest {
  private readonly world: Occupancy;
  private readonly points: GroupPoints[];

  constructor(private readonly model: BrickModel) {
    this.world = model_occupancy(model);
    const count = model.joints.length + 1;
    this.points = Array.from({ length: count }, (_, group) => surface_points(this.world, group));
  }

  /** True when two groups touch, or when a moving group goes below the table. */
  hits(values: number[], pairs?: [number, number][]): boolean {
    const transforms = group_transforms(this.model.joints, values);
    const count = transforms.length;
    for (let group = 1; group < count; group++) if (this.moves(transforms[group]) && reaches_below(this.points[group], transforms[group], -0.2)) return true;
    const list = pairs ?? Array.from({ length: count * count }, (_, index): [number, number] => [Math.floor(index / count), index % count]).filter(([first, second]) => first !== second);
    return list.some(([first, second]) => find_hits(this.world, this.points[first], transforms[first], second, this.points[second], transforms[second], () => true));
  }

  /** Cells of both groups at every point of contact. */
  contacts(values: number[], pairs: [number, number][]): Set<number> {
    const transforms = group_transforms(this.model.joints, values);
    const cells = new Set<number>();
    for (const [first, second] of pairs) {
      find_hits(this.world, this.points[first], transforms[first], second, this.points[second], transforms[second], (own, other) => {
        cells.add(own).add(other);
      });
    }
    return cells;
  }

  private moves(transform: Transform): boolean {
    return transform.some((value, index) => Math.abs(value - (index % 5 === 0 ? 1 : 0)) > 1e-9);
  }
}

/**
 * A removed piece can leave open studs in the path of a moving group.
 * Use a smooth tile in place of each plate that blocks the path with open studs.
 */
function cover_blocking_studs(model: BrickModel): void {
  const { joints, pieces, nx, ny } = model;
  const owner = new Map<number, number>();
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  pieces.forEach((piece, id) => {
    if (is_inserted_part(piece.part) || piece.mounted_on >= 0) return;
    for (let z = piece.z; z < piece.z + piece.size_z; z++)
      for (let y = piece.y; y < piece.y + piece.size_y; y++) for (let x = piece.x; x < piece.x + piece.size_x; x++) owner.set(at(x, y, z), id);
  });
  const find_tile = ({ part, colour, x, y, z, size_x, size_y }: Piece): number | undefined => {
    if (parts[part].kind !== "plate") return undefined;
    for (let row = y; row < y + size_y; row++) for (let column = x; column < x + size_x; column++) if (owner.has(at(column, row, z + 1))) return undefined;
    return parts_of_kind("tile").find((tile) => parts[tile].length === Math.max(size_x, size_y) && parts[tile].width === Math.min(size_x, size_y) && is_available(tile, colour));
  };
  const collisions = new CollisionTest(model);
  joints.forEach((joint, index) => {
    const pairs = moving_pairs(joints, index);
    for (let value = joint.low; value <= joint.high + 1e-6; value += joint.step) {
      for (const cell of collisions.contacts(joints.map((_, number) => (number === index ? value : 0)), pairs)) {
        const piece = pieces[owner.get(cell) ?? -1];
        const tile = piece && find_tile(piece);
        if (tile !== undefined) piece.part = tile;
      }
    }
  });
}

/** Pairs of groups that move against each other when only this joint moves. */
function moving_pairs(joints: ModelJoint[], index: number): [number, number][] {
  const carried = carried_groups(joints, index);
  const still = Array.from({ length: joints.length + 1 }, (_, group) => group).filter((group) => !carried.has(group));
  return [...carried].flatMap((group) => still.flatMap((other): [number, number][] => [[group, other], [other, group]]));
}

/** Measure the real travel of each joint on the finished pieces, then compare the hinge loads with the pin friction. */
export function test_joints(model: BrickModel, notes: string[]): void {
  const { joints } = model;
  if (joints.length === 0) return;
  cover_blocking_studs(model);
  const collisions = new CollisionTest(model);
  const loads = group_loads(model);
  joints.forEach((joint, index) => {
    const carried = carried_groups(joints, index);
    const pairs = moving_pairs(joints, index);
    const values = (value: number) => joints.map((_, number) => (number === index ? value : 0));
    const planned = { low: joint.low, high: joint.high };
    joint.low = joint.high = 0;
    if (collisions.hits(values(0), pairs)) {
      notes.push(`${joint.name} touches other pieces at rest, so it cannot move. Try another layout or a larger size.`);
      return;
    }
    while (joint.high + joint.step <= planned.high + 1e-6 && !collisions.hits(values(joint.high + joint.step), pairs)) joint.high += joint.step;
    while (joint.low - joint.step >= planned.low - 1e-6 && !collisions.hits(values(joint.low - joint.step), pairs)) joint.low -= joint.step;
    if (joint.kind !== "hinge") return;
    joint.hold = pin_friction;
    joint.load = 0;
    /** Positions where the pin holds the arm. */
    const safe: number[] = [];
    const across = joint.axis === "x" ? 1 : 0;
    for (let value = joint.low; value <= joint.high; value += joint.step) {
      const transforms = group_transforms(joints, values(value));
      let torque = 0;
      for (const { group, mass, x, y, z } of loads) {
        if (carried.has(group)) torque += mass * gravity * (transform_point(transforms[group], [x / mass, y / mass, z / mass])[across] - joint.centre_mm[across]);
      }
      joint.load = Math.max(joint.load, Math.abs(torque));
      if (Math.abs(torque) <= pin_friction) safe.push(value);
    }
    if (joint.load > joint.hold) notes.push(`${joint.name} can sink in some positions: gravity turns it with up to ${Math.round(joint.load)} N·mm, and one pin holds about ${joint.hold} N·mm (estimate). ${safe.length > 0 ? `It should hold from ${safe[0]}° to ${safe[safe.length - 1]}°.` : "Put a support below it, or build smaller."}`);
  });
}
