import { parts } from "./catalog";
import { equipment } from "./wheel_parts";
import type { Joint } from "./stability";
import type { Assembly, BrickModel, ModelJoint, Step } from "./types";

/** Directions from the model to the camera for each quarter turn, in studs. The front of the model faces -y. */
export const view_directions: [number, number][] = [[1, -1], [1, 1], [-1, 1], [-1, -1]];
/** Plates that a sight line climbs for each diagonal stud. Matches a camera 35 degrees above the horizon. */
const sight_climb = 2.5;

type Item = { type: "piece"; id: number } | { type: "assembly"; assembly: Assembly };

/**
 * Order the pieces from the bottom up.
 * A piece that hangs in the air goes into a sub-assembly with the piece that holds it.
 * The builder lowers the finished sub-assembly onto the model.
 * Each moving group is a sub-assembly that joins the group that carries it.
 */
export function plan_steps(model: BrickModel, joints: Joint[][], pieces_per_step: number): Assembly {
  const per_step = pieces_per_step > 0 ? pieces_per_step : automatic_step_size(model.pieces.length);
  let next_id = 0;
  const below = joints.map((list, id) => list.filter(({ other }) => comes_before(model, other, id)).map(({ other }) => other));

  const build = (ids: number[], attach_from_side: boolean, moving: ModelJoint[] = []): Assembly => {
    const id = next_id++;
    const sorted = sort_for_building(model, ids);
    const base = model.pieces[sorted[0]].z;
    const members = new Set(ids);
    const placed = new Set<number>();
    const waiting = new Map<number, Set<number>>();
    const column_top = new Map<number, number>();
    const items: Item[] = [];
    const place = (piece_ids: number[]) => {
      for (const piece_id of piece_ids) {
        placed.add(piece_id);
        waiting.delete(piece_id);
        for_each_column(model, piece_id, (column, top) => column_top.set(column, Math.max(column_top.get(column) ?? 0, top)));
      }
    };
    const add_unit = (piece_id: number, groups: Set<Set<number>>) => {
      if (groups.size === 0) {
        items.push({ type: "piece", id: piece_id });
        place([piece_id]);
        return;
      }
      const unit = [piece_id, ...[...groups].flatMap((group) => [...group])];
      items.push({ type: "assembly", assembly: build(unit, is_blocked(unit)) });
      place(unit);
    };
    const carried_pieces: number[] = [];
    let waiting_joints = moving;
    const deadlines = new Map(moving.map((joint) => [joint, first_level_above(model, ids, pieces_of_group(joint.child))]));
    /** Attach the moving groups that have their joint parts in place. Wait until the next piece would close the space above them. */
    const attach_groups = (next_level: number) => {
      const is_last = next_level === Infinity;
      waiting_joints = waiting_joints.filter((joint) => {
        // A hinge pin needs the finished group behind it. Other joints close from above, so they come first.
        const is_ready = joint.kind === "hinge" || joint.kind === "slide" ? is_last || (joint.kind === "slide" && slide_is_ready(model, joint, ids, placed)) : placed.has(joint.link[0]) && next_level >= deadlines.get(joint)!;
        if (!is_ready && !is_last) return true;
        const group = build_group(joint.child, joint.kind === "hinge" || is_blocked(pieces_of_group(joint.child)));
        items.push({ type: "assembly", assembly: group });
        place(group.all_pieces);
        carried_pieces.push(...group.all_pieces);
        return false;
      });
    };
    const is_blocked = (unit: number[]) => unit.some((other) => {
      let hit = false;
      for_each_column(model, other, (column, top) => (hit ||= (column_top.get(column) ?? 0) > top));
      return hit;
    });
    for (const level of group_by_height(model, sorted)) {
      attach_groups(model.pieces[level[0]].z);
      let open = level;
      // Sub-assemblies go first in each layer. Then the normal pieces of the layer close around them.
      for (let changed = true; changed && open.length > 0; ) {
        changed = false;
        for (const wants_group of [true, false]) {
          const left: number[] = [];
          for (const piece_id of open) {
            const supports = below[piece_id].filter((other) => members.has(other));
            const groups = new Set(supports.flatMap((other) => waiting.get(other) ?? []));
            const can_place = model.pieces[piece_id].z === base || supports.some((other) => placed.has(other));
            if (can_place && groups.size > 0 === wants_group) {
              add_unit(piece_id, groups);
              changed = true;
            } else left.push(piece_id);
          }
          open = left;
        }
      }
      for (const piece_id of open) {
        const supports = below[piece_id].filter((other) => members.has(other));
        // Add the small groups to the largest one, so that a wide ceiling does not copy its pieces again and again.
        const groups = [...new Set(supports.flatMap((other) => waiting.get(other) ?? []))].sort((first, second) => second.size - first.size);
        const group = groups[0] ?? new Set<number>();
        for (const other of [piece_id, ...groups.slice(1).flatMap((small) => [...small])]) {
          group.add(other);
          waiting.set(other, group);
        }
      }
    }
    for (const group of new Set(waiting.values())) items.push({ type: "assembly", assembly: build_loose(group) });
    attach_groups(Infinity);
    const all_pieces = [...ids, ...carried_pieces];
    return { id, steps: make_steps(model, items, below, per_step, new Set(all_pieces)), all_pieces, attach_from_side };
  };
  // A loose group exists only when the model is not one body. Its lowest pieces start on the table.
  const build_loose = (group: Set<number>) => build([...group], true);

  /** Pieces that the builder places together with this group. A joint part goes with the part that holds it. */
  const pieces_of_group = (group: number) => model.pieces.flatMap((_, id) => (building_group(model, id) === group ? [id] : []));
  const build_group = (group: number, attach_from_side: boolean): Assembly =>
    build(pieces_of_group(group), attach_from_side, model.joints.filter(({ parent }) => parent === group));
  const bearings = model.pieces.flatMap((p, id) => p.wheel_set !== undefined && p.mounted_on < 0 ? [id] : []);
  if (bearings.length) {
    const chassis = build(model.pieces.flatMap((p,id) => equipment(p.part) ? [] : [id]), false);
    const mounted = (id: number, kind: string) => model.pieces.findIndex(p => p.mounted_on === id && parts[p.part].kind === kind);
    for (const id of bearings) {
      const shaft = mounted(id, "wheel_axle");
      const spacer = mounted(shaft, "wheel_bush");
      const rim = mounted(shaft, "wheel");
      const tyre = mounted(rim, "tyre");
      const view = [0,1,2,3][model.pieces[id].facing];
      // The shoulder is on the inside. Insert the shaft before locking the bearing into the chassis.
      const insert = (assembly: Assembly): void => {
        const index = assembly.steps.findIndex(step => step.pieces.includes(id));
        if (index < 0) {
          const child = assembly.steps.flatMap(s => s.sub_assemblies).find(child => child.all_pieces.includes(id))!;
          insert(child);
        } else {
          const step = assembly.steps[index];
          const split = step.pieces.indexOf(id);
          const all_pieces = [id,shaft,spacer].filter(i=>i>=0);
          const unit = { id: next_id++, all_pieces, attach_from_side: false, steps: [
            { view, pieces: [id], sub_assemblies: [] },
            { view, pieces: all_pieces.slice(1), sub_assemblies: [] },
          ] };
          const before = step.pieces.slice(0, split);
          const after = step.pieces.slice(split+1);
          assembly.steps.splice(index, 1, ...(before.length ? [{ ...step, pieces: before }] : []),
            { pieces: [], sub_assemblies: [unit], view: step.view }, ...(after.length ? [{ ...step, pieces: after }] : []));
        }
        assembly.all_pieces.push(shaft);
        if (spacer >= 0) assembly.all_pieces.push(spacer);
      };
      insert(chassis);
      const wheel = { id: next_id++, all_pieces: [rim,tyre], attach_from_side: true, steps: [
        { view, pieces: [rim], sub_assemblies: [] },
        { view, pieces: [tyre], sub_assemblies: [] },
      ] };
      chassis.steps.push({ view, pieces: [], sub_assemblies: [wheel] });
      chassis.all_pieces.push(rim,tyre);
    }
    return chassis;
  }
  const lid = model.pieces.flatMap((p,id) => p.section === "lid" ? [id] : []);
  if (!lid.length) return build_group(0, false);
  const base = build(model.pieces.flatMap((p,id) => p.section ? [] : [id]), false);
  const cover = build(lid, false);
  base.steps.push({ pieces: [], sub_assemblies: [cover], view: 0 });
  base.all_pieces.push(...cover.all_pieces);
  return base;
}

function building_group(model: BrickModel, id: number): number {
  let piece = model.pieces[id];
  while (piece.mounted_on >= 0) piece = model.pieces[piece.mounted_on];
  return piece.group;
}

/** Height of the lowest piece in `ids` that stands above a piece of the moving group. */
function first_level_above(model: BrickModel, ids: number[], group: number[]): number {
  const lowest = new Map<number, number>();
  for (const id of group) for_each_column(model, id, (column, top) => lowest.set(column, Math.min(lowest.get(column) ?? Infinity, top)));
  let level = Infinity;
  for (const id of ids) {
    const { z } = model.pieces[id];
    for_each_column(model, id, (column) => {
      if (z >= (lowest.get(column) ?? Infinity)) level = Math.min(level, z);
    });
  }
  return level;
}

/** True when every fixed piece below the sliding part is in place. */
function slide_is_ready(model: BrickModel, { child }: ModelJoint, ids: number[], placed: Set<number>): boolean {
  const pieces = model.pieces.filter(({ group }) => group === child);
  const bottom = Math.min(...pieces.map(({ z }) => z));
  // The keel is one plate below the rest, and the rails beside it must be in place too.
  return ids.every((id) => placed.has(id) || model.pieces[id].z > bottom);
}

export function automatic_step_size(piece_count: number): number {
  // A very large build gets larger steps, so that the number of steps stays usable.
  return Math.max(3, Math.min(16, Math.round(Math.sqrt(piece_count) / 2.5)), Math.round(Math.sqrt(piece_count) / 6));
}

/** True when `first` must be in place before `second`. */
function comes_before(model: BrickModel, first: number, second: number): boolean {
  if (model.pieces[second].mounted_on === first) return true;
  if (model.pieces[first].mounted_on === second) return false;
  if (model.pieces[first].z === model.pieces[second].z) return parts[model.pieces[second].part].kind === "bow";
  return model.pieces[first].z < model.pieces[second].z;
}

function for_each_column(model: BrickModel, id: number, visit: (column: number, top: number) => void): void {
  const piece = model.pieces[id];
  // Parts slide over an axle, and a pin stays inside its bricks.
  const { kind } = parts[piece.part];
  if (kind === "axle" || kind === "bush" || kind === "pin") return;
  for (let y = piece.y; y < piece.y + piece.size_y; y++)
    for (let x = piece.x; x < piece.x + piece.size_x; x++) visit(x + model.nx * y, piece.z + piece.size_z);
}

function sort_for_building(model: BrickModel, ids: number[]): number[] {
  const zone = 6;
  const key = (id: number) => {
    const piece = model.pieces[id];
    const row = Math.floor(piece.y / zone);
    const column = row % 2 === 0 ? piece.x : model.nx - piece.x;
    return [piece.z, piece.mounted_on >= 0 || parts[piece.part].kind === "bow" ? 1 : 0, row, column, piece.y];
  };
  return ids
    .map((id) => ({ id, key: key(id) }))
    .sort((first, second) => {
      for (let index = 0; index < first.key.length; index++) {
        const difference = first.key[index] - second.key[index];
        if (difference !== 0) return difference;
      }
      return first.id - second.id;
    })
    .map(({ id }) => id);
}

function group_by_height(model: BrickModel, sorted: number[]): number[][] {
  const levels: number[][] = [];
  for (const id of sorted) {
    const last = levels[levels.length - 1];
    // A bow overhangs a plate at its own base level. Install the entire supporting course first.
    if (last && model.pieces[last[0]].z === model.pieces[id].z &&
        (parts[model.pieces[last[0]].part].kind === "bow") === (parts[model.pieces[id].part].kind === "bow")) last.push(id);
    else levels.push([id]);
  }
  return levels;
}

const max_sub_assemblies_per_step = 3;

function make_steps(model: BrickModel, items: Item[], below: number[][], per_step: number, members: Set<number>): Step[] {
  const steps: Step[] = [];
  let current: Step = { pieces: [], sub_assemblies: [], view: 0 };
  let in_step = new Set<number>();
  const finish = () => {
    if (current.pieces.length + current.sub_assemblies.length > 0) steps.push(current);
    current = { pieces: [], sub_assemblies: [], view: 0 };
    in_step = new Set();
  };
  for (const item of items) {
    if (item.type === "assembly") {
      const { all_pieces } = item.assembly;
      const is_dependent = all_pieces.some((id) => below[id].some((other) => in_step.has(other)));
      if (current.pieces.length > 0 || current.sub_assemblies.length >= max_sub_assemblies_per_step || is_dependent) finish();
      current.sub_assemblies.push(item.assembly);
      for (const id of all_pieces) in_step.add(id);
      continue;
    }
    if (current.sub_assemblies.length > 0) finish();
    const rests_on_new_piece = below[item.id].some((other) => in_step.has(other));
    if (current.pieces.length >= per_step || rests_on_new_piece) finish();
    current.pieces.push(item.id);
    in_step.add(item.id);
  }
  finish();
  choose_views(model, steps, members);
  return steps;
}

/** Turn the model only when the new pieces are hard to see from the current side. */
function choose_views(model: BrickModel, steps: Step[], members: Set<number>): void {
  const owner = new Map<number, number>();
  const key = (x: number, y: number, z: number) => x + model.nx * (y + model.ny * z);
  /** Nothing stands above this plate yet, so a sight line above it is free. */
  let highest = 0;
  let view = 0;
  for (const step of steps) {
    const added = [...step.pieces, ...step.sub_assemblies.flatMap((assembly) => assembly.all_pieces)].filter((id) => members.has(id));
    for (const id of added) {
      const piece = model.pieces[id];
      highest = Math.max(highest, piece.z + piece.size_z);
      for (let z = piece.z; z < piece.z + piece.size_z; z++)
        for (let y = piece.y; y < piece.y + piece.size_y; y++) for (let x = piece.x; x < piece.x + piece.size_x; x++) owner.set(key(x, y, z), id);
    }
    const visible_share = (candidate: number) => {
      const [step_x, step_y] = view_directions[candidate];
      let total = 0;
      for (const id of added) {
        const piece = model.pieces[id];
        let seen = 0;
        for (let y = piece.y; y < piece.y + piece.size_y; y++) {
          for (let x = piece.x; x < piece.x + piece.size_x; x++) {
            let is_visible = true;
            for (let distance = 0.25; is_visible && distance < model.nx + model.ny; distance += 0.25) {
              const cell_x = Math.floor(x + 0.5 + step_x * distance);
              const cell_y = Math.floor(y + 0.5 + step_y * distance);
              const cell_z = Math.floor(piece.z + piece.size_z - 0.1 + sight_climb * distance);
              if (cell_x < 0 || cell_y < 0 || cell_x >= model.nx || cell_y >= model.ny || cell_z >= highest) break;
              const blocker = owner.get(key(cell_x, cell_y, cell_z));
              is_visible = blocker === undefined || blocker === id;
            }
            if (is_visible) seen++;
          }
        }
        total += seen / (piece.size_x * piece.size_y);
      }
      return total / Math.max(1, added.length);
    };
    const current_share = visible_share(view);
    if (current_share < 0.6) {
      const shares = [0, 1, 2, 3].map(visible_share);
      const best = shares.indexOf(Math.max(...shares));
      if (shares[best] > current_share + 0.2) view = best;
    }
    step.view = view;
  }
}

/** Visit every assembly, children before the step that uses them. */
export function for_each_assembly(root: Assembly, visit: (assembly: Assembly) => void): void {
  for (const step of root.steps) for (const child of step.sub_assemblies) for_each_assembly(child, visit);
  visit(root);
}
