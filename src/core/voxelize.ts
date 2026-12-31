import { colours } from "./catalog";
import { ColourMatcher } from "./colour_match";
import { has_material_edges, TrimSamples } from "./trim";
import { cast_lines, SurfaceField, triangle_normal } from "./surface_field";
import type { GridSize } from "./surface_field";
import { empty_cell, hidden_cell, plate_height_mm, stud_pitch_mm } from "./types";
import type { PieceStyle, SceneGeometry, VoxelGrid } from "./types";

/** A cell in a corner shows three faces. The colour that a person chose wins against the other two. */
const paint_weight = 2.5;
const solid_threshold = 0.5;
/** A thin wall or rod keeps a cell when it fills at least this much of it. */
const thin_threshold = 0.15;
/** The neighbours decide about a cell when its coverage is this close to the threshold. */
const close_call = 0.12;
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
  const field = new SurfaceField(points, size, scene);
  const coverage = field.coverage();
  if (vertical_step === 3) average_brick_bands(coverage, size);
  const flat_coverage = flatten_relief(coverage, size);
  const filled = threshold_cells(flat_coverage, size, vertical_step);
  settle_close_calls(flat_coverage, filled, size, vertical_step);
  add_thin_walls(points, filled, field, size, vertical_step);
  const features = protect_features(scene, points, filled, coverage, size, vertical_step);
  close_pinholes(filled, coverage, size, vertical_step);
  if (vertical_step === 1) thicken_sheets(filled, size);
  fill_narrow_undersides(filled, size);
  if (features) for (let i = 0; i < features.length; i++) {
    if (features[i] === 1) filled[i] = 0;
    else if (features[i] === 2) filled[i] = 1;
  }
  const cells = colour_cells(scene, points, filled, field, size, matcher, base_colour, vertical_step);
  // Plain loops, because the mapping form of `from` makes a list of all cells first.
  const rounded = new Uint8Array(coverage.length);
  for (let index = 0; index < rounded.length; index++) rounded[index] = Math.round(Math.min(1, coverage[index]) * 255);
  return {
    grid: { nx, ny, nz, cells, coverage: rounded, features },
    offset: [offset[0], offset[1], offset[2]],
  };
}

/** Sample marked triangles in grid space. Prefer an existing incident cell, even at
 * integer planes, so marking the outside of a wall never adds a second wall.
 * Empty neighbors of a protected opening are recorded before cosmetic repairs. */
function protect_features(scene: SceneGeometry, points: Float32Array, filled: Uint8Array, coverage: Float32Array, { nx, ny, nz }: GridSize, step: number): Uint8Array | undefined {
  if (!scene.detail?.some(Boolean)) return;
  const mask = new Uint8Array(filled.length);
  const layer = nx * ny;
  const counts = [nx, ny, nz / step];
  const strides = [1, nx, layer * step];
  const sample = (x: number, y: number, z: number, level: number) => {
    const point = [x, y, z / step];
    const cell = point.map((v, a) => clamp_cell(v, counts[a]));
    const at = cell[0] + nx * cell[1] + layer * step * cell[2];
    const incident = [at];
    const air: number[] = [];
    for (let a = 0; a < 3; a++) {
      const distance = point[a] - cell[a];
      for (const sign of [-1, 1]) {
        if (cell[a] + sign < 0 || cell[a] + sign >= counts[a]) continue;
        const other = at + sign * strides[a];
        if (Math.abs(distance - (sign > 0 ? 1 : 0)) < 0.27) incident.push(other);
        if (level === 3 && !filled[other] && coverage[other] < thin_threshold) air.push(other);
      }
    }
    if (level === 2) {
      if (filled[at] && coverage[at] < 0.32 && !mask[at]) mask[at] = 3;
      return;
    }
    let best = at;
    for (const index of incident) {
      if (filled[index] > filled[best] || (filled[index] === filled[best] && coverage[index] > coverage[best])) best = index;
      if (level === 3 && !filled[index] && coverage[index] < thin_threshold) air.push(index);
    }
    for (let dz = 0; dz < step; dz++) {
      for (const index of air) if (mask[index + dz * layer] !== 2) mask[index + dz * layer] = 1;
      mask[best + dz * layer] = 2;
    }
  };
  for (let t = 0; t < scene.detail.length; t++) {
    const level = scene.detail[t];
    if (!level) continue;
    const i = t * 9;
    const x = points[i], y = points[i + 1], z = points[i + 2];
    const ux = points[i + 3] - x, uy = points[i + 4] - y, uz = points[i + 5] - z;
    const vx = points[i + 6] - x, vy = points[i + 7] - y, vz = points[i + 8] - z;
    // Subdivide both edges independently. Use interior sample points to avoid bleeding onto an adjacent face.
    const nu = Math.max(1, Math.ceil(2 * Math.hypot(ux, uy, uz / step)));
    const nv = Math.max(1, Math.ceil(2 * Math.hypot(vx, vy, vz / step)));
    for (let a = 0; a < nu; a++) {
      const u = (a + 1 / 3) / nu;
      const n = Math.max(1, Math.ceil((1 - u) * nv));
      for (let b = 0; b < n; b++) {
        const v = (b + 0.5) / n * (1 - u);
        sample(x + u * ux + v * vx, y + u * uy + v * vy, z + u * uz + v * vz, level);
      }
    }
  }
  // Simplification may shave small protrusions, never sever a bridge between two neighbors.
  const tips: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i] === 3) {
    let neighbours = 0;
    for_each_neighbour(i, nx, ny, nz, other => neighbours += filled[other]);
    if (step === 1 && neighbours === 1) tips.push(i);
    mask[i] = 0;
  }
  for (const i of tips) filled[i] = 0;
  return mask;
}

/** Repair isolated holes in a continuous sheet. Opposite edges alone can be a
 * slot. Require four coplanar neighbors and source material in the gap. */
function close_pinholes(filled: Uint8Array, coverage: Float32Array, { nx, ny, nz }: GridSize, step: number): void {
  const layer = nx * ny;
  const stride = layer * step;
  const repairs: number[] = [];
  for (let z = 0; z < nz; z += step) {
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const at = x + nx * y + layer * z;
      if (filled[at] || coverage[at] < thin_threshold) continue;
      const across = x > 0 && x + 1 < nx && filled[at - 1] && filled[at + 1];
      const along = y > 0 && y + 1 < ny && filled[at - nx] && filled[at + nx];
      const up = z > 0 && z + step < nz && filled[at - stride] && filled[at + stride];
      if ((across && along) || ((across || along) && up)) repairs.push(at);
    }
  }
  for (const at of repairs) for (let dz = 0; dz < step; dz++) filled[at + dz * layer] = 1;
}

function clamp_cell(value: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.floor(value)));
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

/**
 * Straight walls often have panels and ribs that are less than half a stud deep. Bricks cannot show this relief.
 * The threshold would turn it into ledges at different heights, so give the whole wall its mean coverage.
 */
function flatten_relief(coverage: Float32Array, { nx, ny, nz }: GridSize): Float32Array {
  const result = coverage.slice();
  const same_level = 0.06;
  const deepest_relief = 0.45;
  const shortest_level = 3;
  const widest_edge = 2;
  const flatten_row = (start: number, step: number, count: number) => {
    /** Parts of the row with one coverage. A gentle curve has no sudden change between its parts, so it stays. */
    const levels: { from: number; to: number; mean: number }[] = [];
    for (let from = 0; from < count; ) {
      let [low, high, sum] = [Infinity, -Infinity, 0];
      let to = from;
      for (; to < count; to++) {
        const value = result[start + to * step];
        if (value < 0.02 || value > 0.98 || Math.max(high, value) - Math.min(low, value) > same_level) break;
        low = Math.min(low, value);
        high = Math.max(high, value);
        sum += value;
      }
      if (to - from >= shortest_level) levels.push({ from, to, mean: sum / (to - from) });
      from = Math.max(to, from + 1);
    }
    for (let first = 0; first < levels.length; ) {
      let last = first;
      let [low, high] = [levels[first].mean, levels[first].mean];
      for (; last + 1 < levels.length; last++) {
        const next = levels[last + 1];
        if (next.from - levels[last].to > widest_edge || Math.abs(next.mean - levels[last].mean) < 2 * same_level) break;
        if (Math.max(high, next.mean) - Math.min(low, next.mean) > deepest_relief) break;
        low = Math.min(low, next.mean);
        high = Math.max(high, next.mean);
      }
      if (last > first) {
        const [from, to] = [levels[first].from, levels[last].to];
        let sum = 0;
        for (let at = from; at < to; at++) sum += result[start + at * step];
        for (let at = from; at < to; at++) result[start + at * step] = sum / (to - from);
      }
      first = last + 1;
    }
  };
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) flatten_row(nx * (y + ny * z), 1, nx);
    for (let x = 0; x < nx; x++) flatten_row(x + nx * ny * z, nx, ny);
  }
  return result;
}

/** Follow the neighbours where the coverage is close to the threshold, so that flat walls do not get single loose cells. */
function settle_close_calls(coverage: Float32Array, filled: Uint8Array, { nx, ny, nz }: GridSize, vertical_step: number): void {
  const layer = nx * ny * vertical_step;
  for (let round = 0; round < 3; round++) {
    const changes: number[] = [];
    for (let z = 0; z < nz; z += vertical_step) {
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const index = x + nx * (y + ny * z);
          if (Math.abs(coverage[index] - solid_threshold) > close_call) continue;
          const count =
            (x > 0 ? filled[index - 1] : 0) + (x < nx - 1 ? filled[index + 1] : 0) + (y > 0 ? filled[index - nx] : 0) + (y < ny - 1 ? filled[index + nx] : 0) +
            (z > 0 ? filled[index - layer] : 1) + (z + vertical_step < nz ? filled[index + layer] : 0);
          if (filled[index] ? count <= 2 : count >= 4) changes.push(index);
        }
      }
    }
    if (changes.length === 0) return;
    for (const index of changes) for (let plate = 0; plate < vertical_step; plate++) filled[index + plate * nx * ny] ^= 1;
  }
}

/**
 * Fill cells for walls that are too thin for the coverage threshold, such as sheet metal.
 * A line through each cell centre finds the walls that it crosses. Each wall without a filled cell gets one.
 */
function add_thin_walls(points: Float32Array, filled: Uint8Array, field: SurfaceField, { nx, ny, nz }: GridSize, vertical_step: number): void {
  const counts = [nx, ny, nz / vertical_step];
  const strides = [1, nx, nx * ny * vertical_step];
  const block_points = vertical_step === 1 ? points : points.map((value, index) => (index % 3 === 2 ? value / vertical_step : value));
  const fill_block = (block: number) => {
    for (let plate = 0; plate < vertical_step; plate++) filled[block + plate * nx * ny] = 1;
  };
  for (let across = 0; across < 3; across++) {
    const [first, second] = [(across + 1) % 3, (across + 2) % 3];
    const hits = new Map<number, number[]>();
    const is_across = new Uint8Array(block_points.length / 9);
    for (let triangle = 0; triangle < is_across.length; triangle++) is_across[triangle] = Math.abs(triangle_normal(block_points, triangle)[across]) >= 0.55 ? 1 : 0;
    cast_lines(block_points, across, [counts[first], counts[second]], [1, 1], (line, depth, triangle) => {
      if (!is_across[triangle]) return;
      const list = hits.get(line);
      if (list) list.push(depth);
      else hits.set(line, [depth]);
    });
    const place = [0, 0, 0];
    const is_open = (line: number, depth: number) => {
      place[first] = (line % counts[first]) + 0.5;
      place[second] = Math.floor(line / counts[first]) + 0.5;
      place[across] = depth;
      return field.is_outside(place[0], place[1], place[2] * vertical_step);
    };
    for (const [line, depths] of hits) {
      depths.sort((left, right) => left - right);
      const base = (line % counts[first]) * strides[first] + Math.floor(line / counts[first]) * strides[second];
      for (let start = 0, end = 0; start < depths.length; start = end + 1) {
        for (end = start; end + 1 < depths.length && depths[end + 1] - depths[end] < 1 && !is_open(line, (depths[end] + depths[end + 1]) / 2); end++);
        const [low, high] = [depths[start], depths[end]];
        let is_shown = high - low > 1.5;
        for (let cell = clamp_cell(low - 0.5, counts[across]); cell <= clamp_cell(high + 0.5, counts[across]) && !is_shown; cell++) is_shown = filled[base + cell * strides[across]] === 1;
        if (!is_shown) fill_block(base + clamp_cell((low + high) / 2, counts[across]) * strides[across]);
      }
    }
  }
  // A leaning wall moves sideways between two layers. Overlap the layers there, so that studs can join them.
  const layer = strides[2];
  for (let block = 0; block < filled.length; block++) {
    if (!filled[block] || Math.floor(block / (nx * ny)) % vertical_step > 0) continue;
    const x = block % nx;
    const y = Math.floor(block / nx) % ny;
    for (const next of [block - layer, block + layer]) {
      if (next < 0 || next >= filled.length || filled[next]) continue;
      const is_corner = (side: number) => filled[next + side] === 1 && filled[block + side] === 0;
      if ((x > 0 && is_corner(-1)) || (x < nx - 1 && is_corner(1)) || (y > 0 && is_corner(-nx)) || (y < ny - 1 && is_corner(nx))) fill_block(next);
    }
  }
}

/**
 * A lid often has a folded edge with a narrow channel below it. The thin sides of the channel cannot hold the edge.
 * Fill channels that have a roof, are open at the bottom, and are narrow and low. Gaps that reach the table stay.
 */
function fill_narrow_undersides(filled: Uint8Array, { nx, ny, nz }: GridSize): void {
  const layer = nx * ny;
  const widest = 3;
  const deepest = 12;
  const is_narrow = (cell: number): boolean => {
    const x = cell % nx;
    const y = Math.floor(cell / nx) % ny;
    for (const [position, count, step] of [[x, nx, 1], [y, ny, nx]]) {
      let [low, high] = [position - 1, position + 1];
      while (low >= 0 && position - low <= widest && !filled[cell + (low - position) * step]) low--;
      while (high < count && high - position <= widest && !filled[cell + (high - position) * step]) high++;
      if (low >= 0 && high < count && high - low - 1 <= widest) return true;
    }
    return false;
  };
  const extra: number[] = [];
  for (let cell = 2 * layer; cell < layer * nz; cell++) {
    if (!filled[cell] || filled[cell - layer]) continue;
    let bottom = cell - layer;
    while (bottom >= 0 && cell - bottom <= (deepest + 1) * layer && !filled[bottom] && is_narrow(bottom)) bottom -= layer;
    if (bottom < 0 || filled[bottom] || cell - bottom > (deepest + 1) * layer) continue;
    for (let gap = cell - layer; gap > bottom; gap -= layer) extra.push(gap);
  }
  for (const cell of extra) filled[cell] = 1;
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

/** Sample the original vertex colors and texture at a point on a triangle. */
export function sample_colour(scene: SceneGeometry, triangle: number, weight_b: number, weight_c: number): [number, number, number] {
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
  field: SurfaceField,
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
  if (!scene.has_colour && !scene.glazing && !paint?.some((colour) => colour >= 0)) return cells;

  const votes = new Map<number, number>();
  const key_stride = colours.length;
  const flat_colours = new Int16Array(points.length / 9).fill(-1);
  const colour_at = (triangle: number, weight_b: number, weight_c: number): number => {
    const painted = paint?.[triangle] ?? -1;
    if (painted >= 0) return painted;
    const glass = scene.glazing?.[triangle] ?? -1;
    if (glass >= 0) return glass;
    if (!scene.has_colour) return base_colour;
    if (flat_colours[triangle] === -1) {
      const at = triangle * 9;
      const varying = scene.texture_indices[triangle] >= 0 || [0, 1, 2].some((i) =>
        scene.colours[at + i] !== scene.colours[at + i + 3] || scene.colours[at + i] !== scene.colours[at + i + 6]);
      flat_colours[triangle] = varying ? -2 : matcher.match(scene.colours[at], scene.colours[at + 1], scene.colours[at + 2]);
    }
    if (flat_colours[triangle] === -2) return matcher.match(...sample_colour(scene, triangle, weight_b, weight_c));
    return flat_colours[triangle];
  };
  const counts = [nx, ny, nz];
  // Sample thin trim and window borders between plate centers. Normalize the
  // votes by actual face area so extra rays do not bias side colors.
  const fine_trim = vertical_step === 1 && field.per_stud === 3 && has_material_edges(scene);
  const lines_per_cell = [field.per_stud, field.per_stud, fine_trim ? 4 : field.per_stud === 3 ? 2 : 1];
  const strides = [1, nx, nx * ny];
  /** Distance that a surface can be from its cell, about one stud. */
  const reach = [1.3, 1.3, 3];
  /** A surface that looks into a narrow gap counts less than one that a person sees from far away. */
  const deep_view = [4, 4, 10];
  const hidden_view = 0.1;
  /** People seldom look at the bottom, so its colour must not win against the top or the sides. */
  const bottom_view = 0.2;
  for (let across = 0; across < 3; across++) {
    const [first, second] = [(across + 1) % 3, (across + 2) % 3];
    const per_cell: [number, number] = [lines_per_cell[first], lines_per_cell[second]];
    const trim = fine_trim && across !== 2
      ? [0,1].map(() => new TrimSamples(counts[first], counts[second], per_cell, key_stride))
      : undefined;
    const area = (across === 2 ? stud_pitch_mm : plate_height_mm) / (per_cell[0] * per_cell[1]);
    const line_count = counts[first] * per_cell[0];
    const starts = new Int32Array(line_count * counts[second] * per_cell[1]).fill(-1);
    const [next, depths, line_colours, weights]: number[][] = [[], [], [], []];
    cast_lines(points, across, [counts[first], counts[second]], per_cell, (line, depth, triangle, weight_b, weight_c) => {
      next.push(starts[line]);
      starts[line] = depths.length;
      depths.push(depth);
      line_colours.push(colour_at(triangle, weight_b, weight_c));
      const level = scene.detail?.[triangle];
      const priority = level === 1 || level === 3 ? 5 : level === 2 ? 0.15 : 1;
      // Preserve thin panes against their backing. Within a multi-material body the
      // glazing competes on its actual surface area so it cannot erase the pillars.
      const panel = scene.glass_bodies?.[scene.body_ids?.[triangle] ?? 0];
      weights.push((paint?.[triangle] ?? -1) >= 0 ? paint_weight * Math.max(1, priority) : panel ? priority * 2.5 : priority);
    });
    const place = [0, 0, 0];
    const voxel = across === 2 ? 1 : 1 / field.per_stud;
    for (let line = 0; line < starts.length; line++) {
      if (starts[line] < 0) continue;
      const order: number[] = [];
      for (let hit = starts[line]; hit >= 0; hit = next[hit]) order.push(hit);
      order.sort((left, right) => depths[left] - depths[right]);
      const [u, v] = [line % line_count, Math.floor(line / line_count)];
      place[first] = (u + 0.5) / per_cell[0];
      place[second] = (v + 0.5) / per_cell[1];
      const base = Math.floor(place[first]) * strides[first] + Math.floor(place[second]) * strides[second];
      for (let at = 0; at < order.length; at++) {
        const depth = depths[order[at]];
        // Look at the surface from both ends of the line. Material below another layer must not show through it.
        for (const side of [-1, 1]) {
          const other = order[at + side];
          const gap = other === undefined ? Infinity : Math.abs(depths[other] - depth);
          let is_visible = other === undefined;
          for (let step = 0.25; step <= 2 && step * voxel < gap && !is_visible; step += 0.25) {
            place[across] = depth + side * step * voxel;
            is_visible = field.is_outside(place[0], place[1], place[2]);
          }
          if (!is_visible) continue;
          // The first filled cell behind the surface shows this colour.
          // A thin sheet rounds to either side of its mathematical plane. Start
          // just outside it, otherwise a buried cell gets the visible paint.
          const start = Math.floor(depth + side * Math.min(0.49, gap * 0.5));
          for (let cell = start; Math.abs(cell - start) <= reach[across]; cell -= side) {
            if (cell < 0 || cell >= counts[across]) continue;
            const index = base + cell * strides[across];
            if (!filled[index]) continue;
            const key = (index - (Math.floor(index / strides[2]) % vertical_step) * strides[2]) * key_stride + line_colours[order[at]];
            if (trim && other === undefined && weights[order[at]] >= 1) trim[Number(side > 0)].hits[line] = key + 1;
            votes.set(key, (votes.get(key) ?? 0) + area * weights[order[at]] * (gap <= deep_view[across] ? hidden_view : across === 2 && side === -1 ? bottom_view : 1));
            break;
          }
        }
      }
    }
    trim?.forEach(side => side.reinforce(votes, stud_pitch_mm * paint_weight));
  }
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
