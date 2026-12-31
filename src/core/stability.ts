import { parts, piece_mass } from "./catalog";
import { group_loads, mass_centres } from "./joint_test";
import { has_stud, has_tube } from "./layout";
import { stud_pitch_mm } from "./types";
import type { BrickModel, Piece, StabilityReport } from "./types";

/** Conservative holding force of one stud in newtons. This is a rule of thumb, not a test result. */
const stud_force = 1;
const gravity = 0.0098;
/** A joint is weak when it carries more than this share of its holding force. */
const allowed_load = 0.5;
const single_stud_limit_grams = 5;

export interface Joint {
  other: number;
  studs: number;
  centre_x: number;
  centre_y: number;
  /** Half of the short side of the joined stud area, in studs. */
  half_span: number;
  /** True for a joint between two moving groups. Joint tests check its load. */
  is_moving: boolean;
}

/** List the joints of every piece. Side tiles join to the brick that holds them. */
export function build_joints(model: BrickModel): Joint[][] {
  const owner = new Map<number, number>();
  const key = (x: number, y: number, z: number) => x + model.nx * (y + model.ny * z);
  model.pieces.forEach((piece, id) => {
    if (piece.mounted_on >= 0) return;
    for (let y = piece.y; y < piece.y + piece.size_y; y++)
      for (let x = piece.x; x < piece.x + piece.size_x; x++) if (has_tube(piece, x, y)) owner.set(key(x, y, piece.z), id);
  });
  const joints: Joint[][] = model.pieces.map(() => []);
  const join = (first: number, second: number, spots: [number, number][], is_moving = false) => {
    const xs = spots.map(([x]) => x);
    const ys = spots.map(([, y]) => y);
    const span = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 1;
    const joint = {
      studs: spots.length,
      centre_x: xs.reduce((sum, x) => sum + x, 0) / xs.length + 0.5,
      centre_y: ys.reduce((sum, y) => sum + y, 0) / ys.length + 0.5,
      half_span: span / 2,
      is_moving,
    };
    joints[first].push({ other: second, ...joint });
    joints[second].push({ other: first, ...joint });
  };
  model.pieces.forEach((piece, id) => {
    const { kind } = parts[piece.part];
    // The studs of a turntable top hold the moving group. The turntable itself is a moving joint.
    if (piece.mounted_on >= 0 && kind !== "turntable_top") {
      join(id, piece.mounted_on, [[piece.x, piece.y], [piece.x + piece.size_x - 1, piece.y + piece.size_y - 1]], piece.group !== model.pieces[piece.mounted_on].group);
      return;
    }
    const spots = new Map<number, [number, number][]>();
    for (let y = piece.y; y < piece.y + piece.size_y; y++) {
      for (let x = piece.x; x < piece.x + piece.size_x; x++) {
        if (!has_stud(piece, x, y)) continue;
        const above = owner.get(key(x, y, piece.z + piece.size_z));
        if (above !== undefined) spots.set(above, [...(spots.get(above) ?? []), [x, y]]);
      }
    }
    for (const [above, list] of spots) join(id, above, list);
  });
  for (const { link: [first, second] } of model.joints) join(first, second, [[model.pieces[second].x, model.pieces[second].y]], true);
  return joints;
}

export function analyse_stability(model: BrickModel, joints: Joint[][]): StabilityReport {
  const { pieces } = model;
  let [mass, sum_x, sum_y] = [0, 0, 0];
  const ground: [number, number][] = [];
  let top = 0;
  for (const piece of pieces) {
    const grams = piece_mass(piece.part);
    mass += grams;
    sum_x += grams * (piece.x + piece.size_x / 2);
    sum_y += grams * (piece.y + piece.size_y / 2);
    top = Math.max(top, piece.z + piece.size_z);
    if (piece.z === 0 && piece.mounted_on < 0) ground.push(...ground_corners(piece));
  }
  const hull = convex_hull(ground);
  // A moving model must stand safely in every position.
  const centres = model.joints.length > 0 ? mass_centres(group_loads(model), model.joints).map(([x, y]): [number, number] => [x / stud_pitch_mm, y / stud_pitch_mm]) : [[sum_x / mass, sum_y / mass] as [number, number]];
  const margin = Math.min(...centres.map((centre) => distance_inside_hull(hull, centre))) * stud_pitch_mm;
  const { connected, weak_joints } = find_weak_joints(model, joints);
  const wanted_margin = Math.min(16, 0.05 * top * 3.2);
  const balance_penalty = margin >= wanted_margin ? 0 : margin <= 0 ? 40 : 40 * (1 - margin / wanted_margin);
  const score = Math.max(0, Math.round(100 - (connected ? 0 : 50) - Math.min(40, 6 * weak_joints.length) - balance_penalty));
  return { piece_count: pieces.length, mass_grams: mass, connected, balance_margin_mm: margin, weak_joints, score };
}

function ground_corners(piece: Piece): [number, number][] {
  const inverted = parts[piece.part].kind === "inverted_slope";
  const spots: [number, number][] = [];
  for (let y = piece.y; y < piece.y + piece.size_y; y++)
    for (let x = piece.x; x < piece.x + piece.size_x; x++)
      if (!inverted || has_tube(piece, x, y)) spots.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
  return spots;
}

function convex_hull(points: [number, number][]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: [number, number][]) => {
    const chain: [number, number][] = [];
    for (const point of list) {
      while (chain.length >= 2) {
        const [a, b] = [chain[chain.length - 2], chain[chain.length - 1]];
        if ((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]) > 0) break;
        chain.pop();
      }
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** Distance from a point to the nearest hull edge. Negative when the point is outside. */
function distance_inside_hull(hull: [number, number][], [x, y]: [number, number]): number {
  let smallest = Infinity;
  hull.forEach(([ax, ay], index) => {
    const [bx, by] = hull[(index + 1) % hull.length];
    const length = Math.hypot(bx - ax, by - ay);
    smallest = Math.min(smallest, ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / length);
  });
  return smallest;
}

/**
 * Find joints that hold a part of the model alone (bridges of the joint graph).
 * Compare the load on each of them with the holding force of its studs.
 */
function find_weak_joints({ pieces }: BrickModel, joints: Joint[][]): { connected: boolean; weak_joints: number[][] } {
  const count = pieces.length;
  const order = new Int32Array(count).fill(-1);
  const lowest = new Int32Array(count);
  const load = pieces.map((piece) => {
    const mass = piece_mass(piece.part);
    return { mass, x: mass * (piece.x + piece.size_x / 2), y: mass * (piece.y + piece.size_y / 2), ground: piece.z === 0 ? 1 : 0 };
  });
  const total = load.reduce((sum, item) => ({ mass: sum.mass + item.mass, x: sum.x + item.x, y: sum.y + item.y, ground: sum.ground + item.ground }), { mass: 0, x: 0, y: 0, ground: 0 });
  const weak_joints: number[][] = [];
  let clock = 0;
  const start = Math.max(0, pieces.findIndex((piece) => piece.z === 0));
  const stack: { id: number; parent: number; next: number }[] = [{ id: start, parent: -1, next: 0 }];
  order[start] = lowest[start] = clock++;
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    const { id } = frame;
    if (frame.next < joints[id].length) {
      const { other } = joints[id][frame.next++];
      if (other === frame.parent) continue;
      if (order[other] >= 0) lowest[id] = Math.min(lowest[id], order[other]);
      else {
        order[other] = lowest[other] = clock++;
        stack.push({ id: other, parent: id, next: 0 });
      }
      continue;
    }
    stack.pop();
    if (frame.parent < 0) continue;
    const { parent } = frame;
    lowest[parent] = Math.min(lowest[parent], lowest[id]);
    if (lowest[id] > order[parent]) {
      const branch = load[id];
      const rest = { mass: total.mass - branch.mass, x: total.x - branch.x, y: total.y - branch.y, ground: total.ground - branch.ground };
      const hanging = branch.ground === 0 ? branch : rest.ground === 0 ? rest : undefined;
      const joint = joints[parent].find((item) => item.other === id)!;
      if (hanging && pieces[id].mounted_on < 0 && !joint.is_moving) {
        const holder = hanging === branch ? parent : id;
        const carried = hanging === branch ? id : parent;
        const lever = Math.hypot(hanging.x / hanging.mass - joint.centre_x, hanging.y / hanging.mass - joint.centre_y);
        const sits_on_top = pieces[carried].z > pieces[holder].z;
        const arm = sits_on_top ? Math.max(0, lever - joint.half_span) : lever + joint.half_span;
        const demand = hanging.mass * gravity * arm;
        const capacity = joint.studs * stud_force * joint.half_span;
        if (demand > allowed_load * capacity || (joint.studs === 1 && hanging.mass > single_stud_limit_grams)) weak_joints.push([parent, id]);
      }
    }
    load[parent].mass += load[id].mass;
    load[parent].x += load[id].x;
    load[parent].y += load[id].y;
    load[parent].ground += load[id].ground;
  }
  return { connected: clock === count, weak_joints };
}
