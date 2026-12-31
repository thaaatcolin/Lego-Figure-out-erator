import { plate_height_mm, stud_pitch_mm } from "./types";
import type { ModelJoint } from "./types";

/** Row-major 3 x 4 matrix: rotation, then translation in the last column. */
export type Transform = number[];
type Point = [number, number, number];
/** The parts of a joint that decide how it moves. */
export type JointMotion = Pick<ModelJoint, "kind" | "axis" | "parent" | "child" | "centre_mm">;

const identity: Transform = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

export function is_rotation(kind: ModelJoint["kind"]): boolean {
  return kind === "turntable" || kind === "hinge";
}

/** Movement of one joint. The value is degrees or millimetres. */
function joint_transform({ kind, axis, centre_mm }: JointMotion, value: number): Transform {
  const along = "xyz".indexOf(axis);
  if (!is_rotation(kind)) {
    const result = [...identity];
    result[4 * along + 3] = value;
    return result;
  }
  const angle = (value * Math.PI) / 180;
  const [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
  const first = (along + 1) % 3;
  const second = (along + 2) % 3;
  const result = [...identity];
  result[4 * first + first] = result[4 * second + second] = cosine;
  result[4 * first + second] = -sine;
  result[4 * second + first] = sine;
  for (const row of [first, second]) {
    result[4 * row + 3] = centre_mm[row] - result[4 * row + first] * centre_mm[first] - result[4 * row + second] * centre_mm[second];
  }
  return result;
}

export function multiply(outer: Transform, inner: Transform): Transform {
  const result = new Array<number>(12);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 4; column++) {
      let sum = column === 3 ? outer[4 * row + 3] : 0;
      for (let index = 0; index < 3; index++) sum += outer[4 * row + index] * inner[4 * index + column];
      result[4 * row + column] = sum;
    }
  }
  return result;
}

/** The inverse of a rotation with a translation. */
function invert(matrix: Transform): Transform {
  const result = new Array<number>(12);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) result[4 * row + column] = matrix[4 * column + row];
    result[4 * row + 3] = -(matrix[row] * matrix[3] + matrix[4 + row] * matrix[7] + matrix[8 + row] * matrix[11]);
  }
  return result;
}

export function transform_point(matrix: Transform, [x, y, z]: Point): Point {
  return [
    matrix[0] * x + matrix[1] * y + matrix[2] * z + matrix[3],
    matrix[4] * x + matrix[5] * y + matrix[6] * z + matrix[7],
    matrix[8] * x + matrix[9] * y + matrix[10] * z + matrix[11],
  ];
}

/** Position of every group for these joint values. Joints come after the joint that carries them. */
export function group_transforms(joints: JointMotion[], values: number[]): Transform[] {
  const transforms: Transform[] = [identity];
  joints.forEach((joint, index) => {
    transforms[joint.child] = multiply(transforms[joint.parent], joint_transform(joint, values[index] ?? 0));
  });
  return transforms;
}

/** The groups that move when this joint moves. */
export function carried_groups(joints: JointMotion[], index: number): Set<number> {
  const carried = new Set([joints[index].child]);
  for (const joint of joints) if (carried.has(joint.parent)) carried.add(joint.child);
  return carried;
}

/** What each cell holds, for the collision test. */
export interface Occupancy {
  nx: number;
  ny: number;
  nz: number;
  /** Group per cell, or -1. */
  groups: Int8Array;
  /** 1 when a stud stands on top of the cell and nothing covers it. */
  studs: Uint8Array;
}

/** Pieces touch in a real build, so test points stay this far inside each cell. */
const skin_mm = 0.45;
const stud_radius_mm = 2.4;
const stud_height_mm = 1.7;

/** Points that stand for the surface cells of one group, sorted by block. */
export interface GroupPoints {
  cells: Int32Array;
  points: Float32Array;
  blocks: PointBlock[];
  /** Marks each block that holds the group, and the blocks around it. */
  near: Uint8Array;
}

/** Points inside one cube of the grid. A test of the cube centre skips most of the points. */
interface PointBlock {
  centre: Point;
  first: number;
  end: number;
}

/** Edge of a block in millimetres, studs and plates. The points of a block stay less than one edge from its centre. */
const block_mm = 32;
const block_studs = block_mm / stud_pitch_mm;
const block_plates = block_mm / plate_height_mm;

function block_counts({ nx, ny, nz }: Occupancy): [number, number, number] {
  return [Math.ceil(nx / block_studs), Math.ceil(ny / block_studs), Math.ceil(nz / block_plates)];
}

export function surface_points(world: Occupancy, group: number): GroupPoints {
  const { nx, ny, nz, groups, studs } = world;
  const [blocks_x, blocks_y, blocks_z] = block_counts(world);
  const near = new Uint8Array(blocks_x * blocks_y * blocks_z);
  const cells_of_block = new Map<number, number[]>();
  const cells: number[] = [];
  const points: number[] = [];
  const layer = nx * ny;
  const half = stud_pitch_mm / 2 - skin_mm;
  for (let index = 0; index < groups.length; index++) {
    if (groups[index] !== group) continue;
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / layer);
    const is_inside =
      x > 0 && x < nx - 1 && y > 0 && y < ny - 1 && z > 0 && z < nz - 1 &&
      groups[index - 1] === group && groups[index + 1] === group && groups[index - nx] === group &&
      groups[index + nx] === group && groups[index - layer] === group && groups[index + layer] === group;
    if (is_inside) continue;
    const block = Math.floor(x / block_studs) + blocks_x * (Math.floor(y / block_studs) + blocks_y * Math.floor(z / block_plates));
    const list = cells_of_block.get(block);
    if (list) list.push(index);
    else cells_of_block.set(block, [index]);
  }
  const blocks: PointBlock[] = [];
  const add_cell = (index: number) => {
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / layer);
    const add = (across: number, along: number, height: number) => {
      cells.push(index);
      points.push((x + 0.5) * stud_pitch_mm + across, (y + 0.5) * stud_pitch_mm + along, z * plate_height_mm + height);
    };
    for (const across of [-half, 0, half]) for (const along of [-half, 0, half]) for (const height of [skin_mm, plate_height_mm - skin_mm]) add(across, along, height);
    if (!studs[index]) return;
    const reach = stud_radius_mm * 0.7;
    for (const across of [-reach, reach]) for (const along of [-reach, reach]) add(across, along, plate_height_mm + stud_height_mm - 0.3);
  };
  for (const [block, list] of cells_of_block) {
    const place = [block % blocks_x, Math.floor(block / blocks_x) % blocks_y, Math.floor(block / (blocks_x * blocks_y))];
    const first = cells.length;
    list.forEach(add_cell);
    blocks.push({ centre: place.map((value) => (value + 0.5) * block_mm) as Point, first, end: cells.length });
    for (let z = Math.max(0, place[2] - 1); z <= Math.min(blocks_z - 1, place[2] + 1); z++)
      for (let y = Math.max(0, place[1] - 1); y <= Math.min(blocks_y - 1, place[1] + 1); y++)
        for (let x = Math.max(0, place[0] - 1); x <= Math.min(blocks_x - 1, place[0] + 1); x++) near[x + blocks_x * (y + blocks_y * z)] = 1;
  }
  return { cells: Int32Array.from(cells), points: Float32Array.from(points), blocks, near };
}

/** False when every cell of the group is more than one block away from this place. */
export function is_near(world: Occupancy, { near }: GroupPoints, [x, y, z]: Point): boolean {
  const [blocks_x, blocks_y, blocks_z] = block_counts(world);
  // A place outside the grid counts as the nearest block at its edge.
  const block_x = Math.min(blocks_x - 1, Math.max(0, Math.floor(x / block_mm)));
  const block_y = Math.min(blocks_y - 1, Math.max(0, Math.floor(y / block_mm)));
  const block_z = Math.min(blocks_z - 1, Math.max(0, Math.floor(z / block_mm)));
  return near[block_x + blocks_x * (block_y + blocks_y * block_z)] === 1;
}

/**
 * Test the points of a moved group against another moved group.
 * Calls `visit` with the own cell and the cell that it hits. A result of true stops the test.
 */
export function find_hits(
  world: Occupancy, { cells, points, blocks }: GroupPoints, own_transform: Transform,
  other: number, other_points: GroupPoints, other_transform: Transform, visit: (own_cell: number, other_cell: number) => boolean | void,
): boolean {
  const { nx, ny, nz, groups, studs } = world;
  const relative = multiply(invert(other_transform), own_transform);
  const layer = nx * ny;
  return blocks.some(({ centre, first, end }) => is_near(world, other_points, transform_point(relative, centre)) && test_points(first, end));

  function test_points(first: number, end: number): boolean {
    for (let index = first; index < end; index++) {
      const [x, y, z] = [points[3 * index], points[3 * index + 1], points[3 * index + 2]];
      const across = (relative[0] * x + relative[1] * y + relative[2] * z + relative[3]) / stud_pitch_mm;
      const along = (relative[4] * x + relative[5] * y + relative[6] * z + relative[7]) / stud_pitch_mm;
      const up = (relative[8] * x + relative[9] * y + relative[10] * z + relative[11]) / plate_height_mm;
      if (across < 0 || along < 0 || up < 0 || across >= nx || along >= ny || up >= nz + 1) continue;
      const [cell_x, cell_y, cell_z] = [Math.floor(across), Math.floor(along), Math.floor(up)];
      const cell = cell_x + nx * cell_y + layer * cell_z;
      if (cell_z < nz && groups[cell] === other) {
        if (visit(cells[index], cell)) return true;
        continue;
      }
      // A stud reaches into the empty cell above its piece.
      const below = cell - layer;
      if (cell_z === 0 || groups[below] !== other || !studs[below]) continue;
      if ((up - cell_z) * plate_height_mm > stud_height_mm - 0.1) continue;
      if (Math.hypot(across - cell_x - 0.5, along - cell_y - 0.5) * stud_pitch_mm > stud_radius_mm) continue;
      if (visit(cells[index], below)) return true;
    }
    return false;
  }
}

/** True when a point of a moved group is below this height. */
export function reaches_below({ points, blocks }: GroupPoints, transform: Transform, height: number): boolean {
  return blocks.some(({ centre, first, end }) => {
    if (transform_point(transform, centre)[2] - block_mm >= height) return false;
    for (let index = 3 * first; index < 3 * end; index += 3) {
      if (transform[8] * points[index] + transform[9] * points[index + 1] + transform[10] * points[index + 2] + transform[11] < height) return true;
    }
    return false;
  });
}
