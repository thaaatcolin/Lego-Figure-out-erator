import { ColourMatcher } from "./colour_match";
import { empty_cell, hidden_cell, plate_height_mm, stud_pitch_mm } from "./types";
import type { PieceStyle, SceneGeometry, VoxelGrid } from "./types";

const samples_per_side = 3;
/** A cell in a corner shows three faces. The colour that a person chose wins against the other two. */
const paint_weight = 2.5;
const solid_threshold = 0.5;
/** A thin wall or rod keeps a cell when it fills at least this much of it. */
const thin_threshold = 0.15;
/** When more columns than this fraction are open, the mesh is not watertight. */
const open_column_limit = 0.03;
/** Enough for the whole build envelope, with its margins. */
export const max_cells = 74_000_000;

export interface Bounds {
  min: [number, number, number];
  size: [number, number, number];
}

export function scene_bounds(scene: SceneGeometry): Bounds {
  const min: Bounds["min"] = [Infinity, Infinity, Infinity];
  const max: Bounds["min"] = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < scene.positions.length; index++) {
    const axis = index % 3;
    const value = scene.positions[index];
    if (value < min[axis]) min[axis] = value;
    if (value > max[axis]) max[axis] = value;
  }
  return { min, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

export interface VoxelizeResult {
  grid: VoxelGrid;
  watertight: boolean;
  /** Position of the source minimum corner in cells. */
  offset: number[];
}

/**
 * Convert triangles into filled cells.
 * `scales` converts source units to millimetres of the finished brick model, one value per axis.
 */
export function voxelize(
  scene: SceneGeometry,
  bounds: Bounds,
  scales: [number, number, number],
  style: PieceStyle,
  matcher: ColourMatcher,
  base_colour: number,
): VoxelizeResult {
  const vertical_step = style === "bricks" ? 3 : 1;
  const extent = [
    (bounds.size[0] * scales[0]) / stud_pitch_mm,
    (bounds.size[1] * scales[1]) / stud_pitch_mm,
    (bounds.size[2] * scales[2]) / plate_height_mm,
  ];
  const nx = Math.max(1, Math.round(extent[0]));
  const ny = Math.max(1, Math.round(extent[1]));
  const nz = Math.max(1, Math.round(extent[2] / vertical_step)) * vertical_step;
  if (nx * ny * nz > max_cells) throw new Error("The model is too large. Decrease the size or the piece target.");

  const offset = [(nx - extent[0]) / 2, (ny - extent[1]) / 2, 0];
  const cell_scale = [scales[0] / stud_pitch_mm, scales[1] / stud_pitch_mm, scales[2] / plate_height_mm];
  const points = new Float32Array(scene.positions.length);
  for (let index = 0; index < points.length; index++) {
    const axis = index % 3;
    points[index] = (scene.positions[index] - bounds.min[axis]) * cell_scale[axis] + offset[axis];
  }

  const size = { nx, ny, nz };
  const by_columns = coverage_from_columns(points, size);
  const watertight = by_columns.open_fraction <= open_column_limit;
  const coverage = watertight ? by_columns.coverage : coverage_from_surface(points, size);
  if (vertical_step === 3) average_brick_bands(coverage, size);
  const filled = threshold_cells(coverage, size, vertical_step);
  add_thin_walls(points, filled, size, vertical_step);
  if (vertical_step === 1) thicken_sheets(filled, size);
  const cells = colour_cells(scene, points, filled, size, matcher, base_colour, vertical_step);
  // Plain loops, because the mapping form of `from` makes a list of all cells first.
  const rounded = new Uint8Array(coverage.length);
  for (let index = 0; index < rounded.length; index++) rounded[index] = Math.round(Math.min(1, coverage[index]) * 255);
  return {
    grid: { nx, ny, nz, cells, coverage: rounded },
    watertight,
    offset: [offset[0], offset[1], offset[2]],
  };
}

interface GridSize {
  nx: number;
  ny: number;
  nz: number;
}

/** Shoot vertical rays through each cell column. Add up the length inside the solid. */
function coverage_from_columns(points: Float32Array, { nx, ny, nz }: GridSize) {
  const columns_x = nx * samples_per_side;
  const columns_y = ny * samples_per_side;
  // The odd offset keeps rays away from triangle edges that sit on round coordinates.
  const jitter_x = 0.0137;
  const jitter_y = 0.0091;
  const first = new Int32Array(columns_x * columns_y).fill(-1);
  const next: number[] = [];
  const heights: number[] = [];
  const signs: number[] = [];

  for (let index = 0; index < points.length; index += 9) {
    const ax = points[index] * samples_per_side - 0.5 - jitter_x;
    const ay = points[index + 1] * samples_per_side - 0.5 - jitter_y;
    const bx = points[index + 3] * samples_per_side - 0.5 - jitter_x;
    const by = points[index + 4] * samples_per_side - 0.5 - jitter_y;
    const cx = points[index + 6] * samples_per_side - 0.5 - jitter_x;
    const cy = points[index + 7] * samples_per_side - 0.5 - jitter_y;
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-12) continue;
    const start_x = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
    const end_x = Math.min(columns_x - 1, Math.floor(Math.max(ax, bx, cx)));
    const start_y = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
    const end_y = Math.min(columns_y - 1, Math.floor(Math.max(ay, by, cy)));
    for (let y = start_y; y <= end_y; y++) {
      for (let x = start_x; x <= end_x; x++) {
        const weight_b = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area;
        const weight_c = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area;
        const weight_a = 1 - weight_b - weight_c;
        if (weight_a < 0 || weight_b < 0 || weight_c < 0) continue;
        const column = x + columns_x * y;
        next.push(first[column]);
        first[column] = heights.length;
        heights.push(weight_a * points[index + 2] + weight_b * points[index + 5] + weight_c * points[index + 8]);
        signs.push(area > 0 ? 1 : -1);
      }
    }
  }

  const coverage = new Float32Array(nx * ny * nz);
  const share = 1 / (samples_per_side * samples_per_side);
  let used_columns = 0;
  let open_columns = 0;
  for (let y = 0; y < columns_y; y++) {
    for (let x = 0; x < columns_x; x++) {
      const crossings: number[] = [];
      for (let entry = first[x + columns_x * y]; entry >= 0; entry = next[entry]) crossings.push(entry);
      if (crossings.length === 0) continue;
      used_columns++;
      crossings.sort((left, right) => heights[left] - heights[right]);
      const cell_base = Math.floor(x / samples_per_side) + nx * Math.floor(y / samples_per_side);
      let winding = 0;
      for (let order = 0; order < crossings.length; order++) {
        winding += signs[crossings[order]];
        if (winding === 0 || order + 1 === crossings.length) continue;
        const from = Math.max(0, heights[crossings[order]]);
        const to = Math.min(nz, heights[crossings[order + 1]]);
        for (let z = Math.floor(from); z < to; z++) {
          coverage[cell_base + nx * ny * z] += share * (Math.min(to, z + 1) - Math.max(from, z));
        }
      }
      if (winding !== 0) open_columns++;
    }
  }
  return { coverage, open_fraction: used_columns === 0 ? 1 : open_columns / used_columns };
}

type SampleVisitor = (x: number, y: number, z: number, triangle: number, weight_b: number, weight_c: number) => void;

/** Visit points spread over every triangle, at most `spacing` cells apart. */
function sample_surface(points: Float32Array, spacing: number, visit: SampleVisitor): void {
  for (let index = 0; index < points.length; index += 9) {
    const edge = (from: number, to: number) =>
      Math.hypot(points[index + to] - points[index + from], points[index + to + 1] - points[index + from + 1], points[index + to + 2] - points[index + from + 2]);
    const divisions = Math.min(2000, Math.max(1, Math.ceil(Math.max(edge(0, 3), edge(3, 6), edge(6, 0)) / spacing)));
    for (let row = 0; row < divisions; row++) {
      for (let column = 0; column < divisions - row; column++) {
        const weight_b = (row + 1 / 3) / divisions;
        const weight_c = (column + 1 / 3) / divisions;
        const weight_a = 1 - weight_b - weight_c;
        visit(
          weight_a * points[index] + weight_b * points[index + 3] + weight_c * points[index + 6],
          weight_a * points[index + 1] + weight_b * points[index + 4] + weight_c * points[index + 7],
          weight_a * points[index + 2] + weight_b * points[index + 5] + weight_c * points[index + 8],
          index / 9,
          weight_b,
          weight_c,
        );
      }
    }
  }
}

function clamp_cell(value: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.floor(value)));
}

/** For open meshes: mark the cells on the surface, then fill everything that the outside cannot reach. */
function coverage_from_surface(points: Float32Array, { nx, ny, nz }: GridSize): Float32Array {
  const shell = new Uint8Array(nx * ny * nz);
  sample_surface(points, 0.4, (x, y, z) => {
    shell[clamp_cell(x, nx) + nx * (clamp_cell(y, ny) + ny * clamp_cell(z, nz))] = 1;
  });
  const outside = new Uint8Array(shell.length);
  const stack: number[] = [];
  const reach = (index: number) => {
    if (!shell[index] && !outside[index]) {
      outside[index] = 1;
      stack.push(index);
    }
  };
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++)
        if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) reach(x + nx * (y + ny * z));
  while (stack.length > 0) {
    const index = stack.pop()!;
    for_each_neighbour(index, nx, ny, nz, reach);
  }
  const coverage = new Float32Array(outside.length);
  for (let index = 0; index < coverage.length; index++) coverage[index] = 1 - outside[index];
  return coverage;
}

/** Visit the six face neighbours that are inside the grid. */
export function for_each_neighbour(index: number, nx: number, ny: number, nz: number, visit: (neighbour: number) => void): void {
  const layer = nx * ny;
  const x = index % nx;
  const y = Math.floor(index / nx) % ny;
  const z = Math.floor(index / layer);
  if (x > 0) visit(index - 1);
  if (x < nx - 1) visit(index + 1);
  if (y > 0) visit(index - nx);
  if (y < ny - 1) visit(index + nx);
  if (z > 0) visit(index - layer);
  if (z < nz - 1) visit(index + layer);
}

function average_brick_bands(coverage: Float32Array, { nx, ny, nz }: GridSize): void {
  const layer = nx * ny;
  for (let z = 0; z < nz; z += 3) {
    for (let index = z * layer; index < (z + 1) * layer; index++) {
      const mean = (coverage[index] + coverage[index + layer] + coverage[index + 2 * layer]) / 3;
      coverage[index] = coverage[index + layer] = coverage[index + 2 * layer] = mean;
    }
  }
}

function threshold_cells(coverage: Float32Array, { nx, ny, nz }: GridSize, vertical_step: number): Uint8Array {
  const filled = new Uint8Array(coverage.length);
  for (let index = 0; index < filled.length; index++) if (coverage[index] >= solid_threshold) filled[index] = 1;
  const layer = nx * ny;
  const at = (x: number, y: number, z: number) =>
    x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? 0 : coverage[x + nx * y + layer * z];
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const index = x + nx * y + layer * z;
        const value = coverage[index];
        if (value < thin_threshold || value >= solid_threshold) continue;
        const pairs = [
          [at(x - 1, y, z), at(x + 1, y, z)],
          [at(x, y - 1, z), at(x, y + 1, z)],
          [at(x, y, z - vertical_step), at(x, y, z + vertical_step)],
        ];
        if (pairs.some(([before, after]) => before >= solid_threshold || after >= solid_threshold)) continue;
        if (pairs.some(([before, after]) => value >= before && value > after)) filled[index] = 1;
      }
    }
  }
  return filled;
}

/** Hidden surface that a cell needs before it counts as a wall. A full wall shows two sides of 1 x 1 cell. */
const area_for_thin_wall = 0.9;

/**
 * Fill cells for walls that are too thin for the coverage threshold, such as sheet metal.
 * A surface point counts as shown when its cell is filled.
 * It also counts when the nearest cell across the wall is filled.
 * Cells along the wall do not count, because they would leave gaps in the wall.
 */
function add_thin_walls(points: Float32Array, filled: Uint8Array, { nx, ny, nz }: GridSize, vertical_step: number): void {
  const layer = nx * ny;
  const blocks = nz / vertical_step;
  const { axes: across, areas } = triangle_walls(points, vertical_step);
  const is_filled = (x: number, y: number, block: number) =>
    x >= 0 && y >= 0 && block >= 0 && x < nx && y < ny && block < blocks && filled[x + nx * y + layer * vertical_step * block] === 1;
  const side = (value: number, cell: number) => (value - cell < 0.5 ? -1 : 1);
  const is_shown = (x: number, y: number, z: number, axes: number) => {
    const height = z / vertical_step;
    const [cell_x, cell_y, block] = [clamp_cell(x, nx), clamp_cell(y, ny), clamp_cell(height, blocks)];
    for (const step_x of axes & 1 ? [0, side(x, cell_x)] : [0])
      for (const step_y of axes & 2 ? [0, side(y, cell_y)] : [0])
        for (const step_z of axes & 4 ? [0, side(height, block)] : [0]) if (is_filled(cell_x + step_x, cell_y + step_y, block + step_z)) return true;
    return false;
  };
  const hidden = new Map<number, number[]>();
  // Long and narrow triangles get dense samples, so each sample carries its share of the area.
  const sample_counts = new Uint32Array(areas.length);
  sample_surface(points, 0.45, (_x, _y, _z, triangle) => sample_counts[triangle]++);
  sample_surface(points, 0.45, (x, y, z, triangle) => {
    if (is_shown(x, y, z, across[triangle])) return;
    const cell = clamp_cell(x, nx) + nx * clamp_cell(y, ny) + layer * vertical_step * clamp_cell(z / vertical_step, blocks);
    const list = hidden.get(cell);
    const area = areas[triangle] / sample_counts[triangle];
    if (list) list.push(x, y, z, across[triangle], area);
    else hidden.set(cell, [x, y, z, across[triangle], area]);
  });
  // The fullest cells come first, so that a wall between two cells does not become twice as thick.
  const candidates = [...hidden].map(([cell, list]) => ({ cell, list, area: list.reduce((sum, value, index) => (index % 5 === 4 ? sum + value : sum), 0) }));
  for (const { cell, list } of candidates.sort((first, second) => second.area - first.area || first.cell - second.cell)) {
    let area = 0;
    for (let index = 0; index < list.length; index += 5) if (!is_shown(list[index], list[index + 1], list[index + 2], list[index + 3])) area += list[index + 4];
    if (area < area_for_thin_wall) continue;
    for (let plate = 0; plate < vertical_step; plate++) filled[cell + plate * layer] = 1;
  }
}

/**
 * A flat sheet of one plate cannot hold together, because no second layer locks its pieces.
 * Add a plate below it.
 */
function thicken_sheets(filled: Uint8Array, { nx, ny, nz }: GridSize): void {
  const layer = nx * ny;
  const is_thin = (cell: number) => filled[cell] === 1 && !(cell >= layer && filled[cell - layer]) && !(cell + layer < layer * nz && filled[cell + layer]);
  const extra: number[] = [];
  for (let z = 0; z < nz; z++) {
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        const cell = x + nx * y + layer * z;
        if (!is_thin(cell) || [-1, 1, -nx, nx].filter((step) => is_thin(cell + step)).length < 2) continue;
        if (z > 0) extra.push(cell - layer);
        else if (z + 1 < nz) extra.push(cell + layer);
      }
    }
  }
  for (const cell of extra) filled[cell] = 1;
}

/** Area of each triangle in cells, and a bit mask of the axes that go through it: 1 = x, 2 = y, 4 = z. */
function triangle_walls(points: Float32Array, vertical_step: number): { axes: Uint8Array; areas: Float32Array } {
  const axes = new Uint8Array(points.length / 9);
  const areas = new Float32Array(axes.length);
  for (let index = 0; index < points.length; index += 9) {
    const edge = (corner: number, axis: number) => (points[index + corner * 3 + axis] - points[index + axis]) / (axis === 2 ? vertical_step : 1);
    const normal = [0, 1, 2].map((axis) => {
      const [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
      return Math.abs(edge(1, next) * edge(2, last) - edge(1, last) * edge(2, next));
    });
    areas[index / 9] = Math.hypot(...normal) / 2;
    const limit = Math.hypot(...normal) * 0.4;
    axes[index / 9] = normal.reduce((mask, value, axis) => (value >= limit ? mask | (1 << axis) : mask), 0);
  }
  return { axes, areas };
}

function sample_colour(scene: SceneGeometry, triangle: number, weight_b: number, weight_c: number): [number, number, number] {
  const weight_a = 1 - weight_b - weight_c;
  const base = triangle * 9;
  const mix = (channel: number) =>
    weight_a * scene.colours[base + channel] + weight_b * scene.colours[base + 3 + channel] + weight_c * scene.colours[base + 6 + channel];
  const colour: [number, number, number] = [mix(0), mix(1), mix(2)];
  const texture = scene.textures[scene.texture_indices[triangle]];
  if (texture) {
    const uv = triangle * 6;
    const u = weight_a * scene.uvs[uv] + weight_b * scene.uvs[uv + 2] + weight_c * scene.uvs[uv + 4];
    const v = weight_a * scene.uvs[uv + 1] + weight_b * scene.uvs[uv + 3] + weight_c * scene.uvs[uv + 5];
    const pixel_x = clamp_cell((u - Math.floor(u)) * texture.width, texture.width);
    const pixel_y = clamp_cell((v - Math.floor(v)) * texture.height, texture.height);
    const pixel = 4 * (pixel_x + texture.width * pixel_y);
    for (let channel = 0; channel < 3; channel++) colour[channel] *= texture.data[pixel + channel] / 255;
  }
  return [Math.round(colour[0]), Math.round(colour[1]), Math.round(colour[2])];
}

/** Give each visible cell the colour that covers most of its surface. */
function colour_cells(
  scene: SceneGeometry,
  points: Float32Array,
  filled: Uint8Array,
  { nx, ny, nz }: GridSize,
  matcher: ColourMatcher,
  base_colour: number,
  vertical_step: number,
): Int16Array {
  const cells = new Int16Array(filled.length);
  for (let index = 0; index < filled.length; index++) {
    if (!filled[index]) {
      cells[index] = empty_cell;
      continue;
    }
    let neighbours = 0;
    for_each_neighbour(index, nx, ny, nz, (neighbour) => (neighbours += filled[neighbour]));
    cells[index] = neighbours === 6 ? hidden_cell : base_colour;
  }
  const { paint } = scene;
  if (!scene.has_colour && !paint?.some((colour) => colour >= 0)) return cells;

  const votes = new Map<number, number>();
  const key_stride = 64;
  sample_surface(points, 0.45, (x, y, z, triangle, weight_b, weight_c) => {
    const base = triangle * 9;
    // Move the sample a little into the solid, so that it votes for a filled cell.
    const ux = points[base + 3] - points[base];
    const uy = points[base + 4] - points[base + 1];
    const uz = points[base + 5] - points[base + 2];
    const vx = points[base + 6] - points[base];
    const vy = points[base + 7] - points[base + 1];
    const vz = points[base + 8] - points[base + 2];
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...normal) || 1;
    const painted = paint?.[triangle] ?? -1;
    const colour = painted >= 0 ? painted : scene.has_colour ? matcher.match(...sample_colour(scene, triangle, weight_b, weight_c)) : base_colour;
    const weight = painted >= 0 ? paint_weight : 1;
    for (const depth of [0.2, 0.6]) {
      const cell_x = clamp_cell(x - (normal[0] / length) * depth, nx);
      const cell_y = clamp_cell(y - (normal[1] / length) * depth, ny);
      const cell_z = clamp_cell(z - (normal[2] / length) * depth, nz);
      const index = cell_x + nx * (cell_y + ny * (cell_z - (cell_z % vertical_step)));
      const key = index * key_stride + colour;
      votes.set(key, (votes.get(key) ?? 0) + weight);
    }
  });
  const best_votes = new Map<number, [number, number]>();
  for (const [key, count] of votes) {
    const index = Math.floor(key / key_stride);
    const best = best_votes.get(index);
    if (!best || count > best[1]) best_votes.set(index, [key % key_stride, count]);
  }

  const layer = nx * ny;
  const queue: number[] = [];
  const pending = new Uint8Array(cells.length);
  for (let index = 0; index < cells.length; index++) {
    if (cells[index] === empty_cell) continue;
    const z = Math.floor(index / layer);
    const vote = best_votes.get(index - (z % vertical_step) * layer);
    if (vote) {
      if (cells[index] !== hidden_cell) cells[index] = vote[0];
      queue.push(index);
    } else {
      pending[index] = 1;
    }
  }
  // Spread colours to visible cells that no sample reached.
  const spread = cells.slice();
  for (const index of queue) {
    const z = Math.floor(index / layer);
    spread[index] = best_votes.get(index - (z % vertical_step) * layer)![0];
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head];
    for_each_neighbour(index, nx, ny, nz, (neighbour) => {
      if (!pending[neighbour]) return;
      pending[neighbour] = 0;
      spread[neighbour] = spread[index];
      if (cells[neighbour] !== hidden_cell) cells[neighbour] = spread[index];
      queue.push(neighbour);
    });
  }
  return cells;
}
