import { empty_cell, hidden_cell } from "./types";
import type { VoxelGrid } from "./types";

/** Copy a grid into a new one. The offsets move the old origin. */
export function resize_grid(grid: VoxelGrid, nx: number, ny: number, nz: number, offset_x: number, offset_y: number, offset_z: number): VoxelGrid {
  const cells = new Int16Array(nx * ny * nz).fill(empty_cell);
  const coverage = new Uint8Array(cells.length);
  const features = grid.features && new Uint8Array(cells.length);
  const first_x = Math.max(0, -offset_x);
  const end_x = Math.min(grid.nx, nx - offset_x);
  if (end_x > first_x) {
    for (let z = Math.max(0, -offset_z); z < Math.min(grid.nz, nz - offset_z); z++) {
      for (let y = Math.max(0, -offset_y); y < Math.min(grid.ny, ny - offset_y); y++) {
        const from = grid.nx * (y + grid.ny * z);
        const to = offset_x + first_x + nx * (y + offset_y + ny * (z + offset_z));
        cells.set(grid.cells.subarray(from + first_x, from + end_x), to);
        coverage.set(grid.coverage.subarray(from + first_x, from + end_x), to);
        if (features) features.set(grid.features!.subarray(from + first_x, from + end_x), to);
      }
    }
  }
  return { nx, ny, nz, cells, coverage, features };
}

/** First and last filled cell on each axis. `high` is -1 when nothing is filled. */
export function filled_range({ cells, nx, ny, nz }: VoxelGrid): { low: number[]; high: number[] } {
  const low = [nx, ny, nz];
  const high = [-1, -1, -1];
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      const row = nx * (y + ny * z);
      let first = 0;
      while (first < nx && cells[row + first] === empty_cell) first++;
      if (first === nx) continue;
      let last = nx - 1;
      while (cells[row + last] === empty_cell) last--;
      if (first < low[0]) low[0] = first;
      if (last > high[0]) high[0] = last;
      if (y < low[1]) low[1] = y;
      if (y > high[1]) high[1] = y;
      if (z < low[2]) low[2] = z;
      high[2] = z;
    }
  }
  return { low, high };
}

/** Remove empty margins. The bottom moves by whole vertical steps. */
export function trim_grid(grid: VoxelGrid, vertical_step: number): VoxelGrid {
  const { low, high } = filled_range(grid);
  if (high[0] < 0) throw new Error("Nothing is left at this size. Increase the size or the piece target.");
  low[2] -= low[2] % vertical_step;
  const height = Math.ceil((high[2] - low[2] + 1) / vertical_step) * vertical_step;
  return resize_grid(grid, high[0] - low[0] + 1, high[1] - low[1] + 1, height, -low[0], -low[1], -low[2]);
}

export interface JoinResult {
  bridged: number;
  dropped: number;
  needs_base: boolean;
}

/**
 * Join bodies that do not touch. Grounded bodies can share a base, leaving real
 * gaps between them. Bridge short gaps to floating details where possible.
 * Works on blocks that are `vertical_step` plates high.
 */
export function join_loose_bodies(grid: VoxelGrid, vertical_step: number, allow_base: boolean): JoinResult {
  const { nx, ny, cells } = grid;
  const levels = Math.floor(grid.nz / vertical_step);
  const layer = nx * ny;
  const block_count = layer * levels;
  const cell_of = (block: number) => (block % layer) + layer * vertical_step * Math.floor(block / layer);
  const block_filled = (block: number) => {
    for (let step = 0; step < vertical_step; step++) if (cells[cell_of(block) + step * layer] !== empty_cell) return true;
    return false;
  };
  /** Step to each of the six neighbours. The opposite step is at `index ^ 1`. */
  const steps = [-1, 1, -nx, nx, -layer, layer];
  const has_neighbour = (block: number, direction: number): boolean => {
    switch (direction) {
      case 0: return block % nx > 0;
      case 1: return block % nx < nx - 1;
      case 2: return Math.floor(block / nx) % ny > 0;
      case 3: return Math.floor(block / nx) % ny < ny - 1;
      case 4: return block >= layer;
      default: return block < block_count - layer;
    }
  };

  const labels = new Int32Array(block_count).fill(-1);
  const sizes: number[] = [];
  const protected_labels = new Set<number>();
  const first_blocks: number[] = [];
  for (let start = 0; start < block_count; start++) {
    if (labels[start] >= 0 || !block_filled(start)) continue;
    const label = sizes.length;
    const open = [start];
    let size = 0;
    labels[start] = label;
    for (let block = open.pop(); block !== undefined; block = open.pop()) {
      size++;
      if (grid.features?.[cell_of(block)] === 2) protected_labels.add(label);
      for (let direction = 0; direction < 6; direction++) {
        const neighbour = block + steps[direction];
        if (has_neighbour(block, direction) && labels[neighbour] < 0 && block_filled(neighbour)) {
          labels[neighbour] = label;
          open.push(neighbour);
        }
      }
    }
    sizes.push(size);
    first_blocks.push(start);
  }
  const result: JoinResult = { bridged: 0, dropped: 0, needs_base: false };
  if (sizes.length < 2) return result;

  const main = sizes.reduce((best, size, label) => (size > sizes[best] ? label : best), 0);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const min_size = Math.max(2, total * 0.002);
  const max_gap = Math.min(250, Math.max(4, Math.round(0.12 * Math.max(nx, ny, levels))));
  // Search outward from the main body. Each found body joins the search front.
  const unknown = 255;
  /** Direction of the step that reached a block. */
  const arrival = new Uint8Array(block_count);
  const distance = new Uint8Array(block_count).fill(unknown);
  let front: number[] = [];
  /** Put the edge of a body on the front. */
  const absorb = (label: number) => {
    const open = [first_blocks[label]];
    distance[open[0]] = 0;
    for (let block = open.pop(); block !== undefined; block = open.pop()) {
      let is_edge = false;
      for (let direction = 0; direction < 6; direction++) {
        if (!has_neighbour(block, direction)) continue;
        const neighbour = block + steps[direction];
        if (labels[neighbour] !== label) is_edge = true;
        else if (distance[neighbour] !== 0) {
          distance[neighbour] = 0;
          open.push(neighbour);
        }
      }
      if (is_edge) front.push(block);
    }
  };
  absorb(main);
  const joined = new Set([main]);
  if (allow_base && first_blocks[main] < layer) {
    for (let label = 0; label < sizes.length; label++) {
      if (label === main || first_blocks[label] >= layer || (sizes[label] < min_size && !protected_labels.has(label))) continue;
      joined.add(label);
      absorb(label);
      result.needs_base = true;
    }
  }
  while (front.length > 0) {
    const current = front;
    front = [];
    for (const block of current) {
      for (let direction = 0; direction < 6; direction++) {
        const neighbour = block + steps[direction];
        if (!has_neighbour(block, direction) || distance[neighbour] !== unknown) continue;
        const label = labels[neighbour];
        if (label >= 0) {
          // A thin, angled detail can fall below the fill threshold for one or
          // two cells. Only reconnect it if the source spans the entire gap.
          if (sizes[label] < min_size && !protected_labels.has(label)) {
            if (distance[block] > 2 || grid.coverage[cell_of(neighbour)] < 32) continue;
            let supported = true;
            for (let step = block; distance[step] > 0; step += steps[arrival[step] ^ 1]) {
              if (grid.coverage[cell_of(step)] === 0) supported = false;
            }
            if (!supported) continue;
          }
          for (let step = block; distance[step] > 0; step += steps[arrival[step] ^ 1]) {
            const colour = body_colour(cells, cell_of(neighbour), vertical_step, layer);
            for (let plate = 0; plate < vertical_step; plate++) cells[cell_of(step) + plate * layer] = colour;
            labels[step] = main;
          }
          joined.add(label);
          result.bridged++;
          absorb(label);
        } else if (distance[block] < max_gap && grid.features?.[cell_of(neighbour)] !== 1) {
          distance[neighbour] = distance[block] + 1;
          arrival[neighbour] = direction;
          front.push(neighbour);
        }
      }
    }
  }
  // Preserve a marked island even if a protected opening blocks every route.
  // The attachment check will flag it as disconnected, so the user can revise it.
  for (const label of protected_labels) joined.add(label);
  for (let block = 0; block < block_count; block++) {
    if (labels[block] < 0 || joined.has(labels[block])) continue;
    for (let plate = 0; plate < vertical_step; plate++) cells[cell_of(block) + plate * layer] = empty_cell;
  }
  result.dropped = sizes.length - joined.size;
  return result;
}

function body_colour(cells: Int16Array, cell: number, vertical_step: number, layer: number): number {
  for (let plate = 0; plate < vertical_step; plate++) if (cells[cell + plate * layer] >= 0) return cells[cell + plate * layer];
  return hidden_cell;
}

const band_plates = 3;
/** Each brick layer of a ceiling can reach this far past the layer below. */
const corbel_studs = 2;
const pillar_pitch = 8;

/**
 * Remove hidden cells from the core.
 * Ceilings close step by step like a stone arch, so that every brick rests on the layer below it.
 */
export function hollow_out(grid: VoxelGrid, shell_studs: number, reinforce: boolean): void {
  const { nx, ny, nz, cells } = grid;
  const layer = nx * ny;
  const bands = Math.floor(nz / band_plates);
  const solid = Array.from({ length: bands }, (_, band) => {
    const mask = new Uint8Array(layer);
    for (let cell = 0; cell < layer; cell++) {
      mask[cell] = [0, 1, 2].every((plate) => cells[cell + layer * (band * band_plates + plate)] !== empty_cell) ? 1 : 0;
    }
    return mask;
  });
  const cores = solid.map((mask) => box_filter(mask, nx, ny, shell_studs, "erode"));
  const voids: Uint8Array[] = [];
  for (let band = bands - 1; band >= 0; band--) {
    const candidate = new Uint8Array(layer);
    for (let cell = 0; cell < layer; cell++) {
      // Keep the bottom skin, including under a hollow shell.
      candidate[cell] = band > 0 && band + 1 < bands && cores[band][cell] && solid[band + 1][cell] && solid[band - 1][cell] ? 1 : 0;
    }
    voids[band] = limit_ceiling(candidate, voids[band + 1] ?? new Uint8Array(layer), nx, ny);
  }
  for (let band = 0; band < bands; band++) {
    for (let cell = 0; cell < layer; cell++) {
      if (!voids[band][cell]) continue;
      const is_pillar = reinforce && (cell % nx) % pillar_pitch < 2 && Math.floor(cell / nx) % pillar_pitch < 2;
      if (is_pillar) continue;
      for (let plate = 0; plate < band_plates; plate++) {
        const at = cell + layer * (band * band_plates + plate);
        if (grid.features?.[at] !== 2) cells[at] = empty_cell;
      }
    }
  }
}

function box_filter(mask: Uint8Array, nx: number, ny: number, radius: number, mode: "erode" | "dilate"): Uint8Array {
  const wanted = mode === "dilate" ? 1 : 0;
  const pass = (input: Uint8Array, count: number, step: number, lines: number, line_step: number) => {
    const output = new Uint8Array(input.length);
    for (let line = 0; line < lines; line++) {
      for (let position = 0; position < count; position++) {
        let found = false;
        for (let offset = -radius; offset <= radius && !found; offset++) {
          const other = position + offset;
          const value = other < 0 || other >= count ? 0 : input[line * line_step + other * step];
          found = value === wanted;
        }
        output[line * line_step + position * step] = found ? wanted : 1 - wanted;
      }
    }
    return output;
  };
  return pass(pass(mask, nx, 1, ny, nx), ny, nx, nx, 1);
}

/** Keep the part of a void that the layer above can cover. */
function limit_ceiling(candidate: Uint8Array, above: Uint8Array, nx: number, ny: number): Uint8Array {
  const reach = box_filter(above, nx, ny, corbel_studs, "dilate");
  const result = new Uint8Array(candidate.length);
  const labels = new Uint8Array(candidate.length);
  for (let start = 0; start < candidate.length; start++) {
    if (!candidate[start] || labels[start]) continue;
    const region = [start];
    labels[start] = 1;
    for (let head = 0; head < region.length; head++) {
      const cell = region[head];
      const x = cell % nx;
      const visit = (other: number) => {
        if (candidate[other] && !labels[other]) {
          labels[other] = 1;
          region.push(other);
        }
      };
      if (x > 0) visit(cell - 1);
      if (x < nx - 1) visit(cell + 1);
      if (cell >= nx) visit(cell - nx);
      if (cell < nx * (ny - 1)) visit(cell + nx);
    }
    if (region.some((cell) => above[cell])) {
      for (const cell of region) result[cell] = reach[cell];
      continue;
    }
    // Nothing is open above. Start the void at the middle of the region.
    let core = new Uint8Array(candidate.length);
    for (const cell of region) core[cell] = 1;
    for (;;) {
      const smaller = box_filter(core, nx, ny, 1, "erode");
      if (!smaller.includes(1)) break;
      core = smaller as Uint8Array<ArrayBuffer>;
    }
    for (const cell of region) result[cell] = core[cell];
  }
  return result;
}

/** Add one plate of height above every exposed full brick, so that a tile can cover the studs. */
export function add_tile_layer(grid: VoxelGrid, highest_layer = Infinity): VoxelGrid {
  const result = resize_grid(grid, grid.nx, grid.ny, grid.nz + 1, 0, 0, 0);
  const layer = grid.nx * grid.ny;
  for (let z = band_plates - 1; z < Math.min(grid.nz, highest_layer); z += band_plates) {
    for (let cell = 0; cell < layer; cell++) {
      const index = cell + layer * z;
      const full = [0, 1, 2].every((plate) => grid.cells[index - plate * layer] !== empty_cell);
      const exposed = z + 1 >= grid.nz || grid.cells[index + layer] === empty_cell;
      if (!full || !exposed || grid.features?.[index + layer] === 1 || !sees_sky(grid, index + layer)) continue;
      result.cells[index + layer] = grid.cells[index];
      result.coverage[index + layer] = 255;
    }
  }
  return result;
}

function sees_sky(grid: VoxelGrid, start: number): boolean {
  for (let index = start; index < grid.cells.length; index += grid.nx * grid.ny) if (grid.cells[index] !== empty_cell) return false;
  return true;
}

export interface Rectangle {
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
}

/** Put the model on a flat base. The rectangle can extend past the grid. */
export function add_base(grid: VoxelGrid, area: Rectangle, thickness: number, colour: number): VoxelGrid {
  const min_x = Math.min(0, area.min_x);
  const min_y = Math.min(0, area.min_y);
  const nx = Math.max(grid.nx - 1, area.max_x) - min_x + 1;
  const ny = Math.max(grid.ny - 1, area.max_y) - min_y + 1;
  const result = resize_grid(grid, nx, ny, grid.nz + thickness, -min_x, -min_y, thickness);
  for (let z = 0; z < thickness; z++) {
    for (let y = area.min_y - min_y; y <= area.max_y - min_y; y++) {
      for (let x = area.min_x - min_x; x <= area.max_x - min_x; x++) {
        result.cells[x + nx * (y + ny * z)] = colour;
        result.coverage[x + nx * (y + ny * z)] = 255;
      }
    }
  }
  return result;
}

/** Balance of the filled cells: centre of mass, and the box around the ground contact. */
export function ground_contact(grid: VoxelGrid): { centre_x: number; centre_y: number; contact: Rectangle } {
  let [mass, sum_x, sum_y] = [0, 0, 0];
  const contact: Rectangle = { min_x: grid.nx, min_y: grid.ny, max_x: -1, max_y: -1 };
  for (let index = 0; index < grid.cells.length; index++) {
    if (grid.cells[index] === empty_cell) continue;
    const x = index % grid.nx;
    const y = Math.floor(index / grid.nx) % grid.ny;
    mass++;
    sum_x += x + 0.5;
    sum_y += y + 0.5;
    if (index < grid.nx * grid.ny) {
      contact.min_x = Math.min(contact.min_x, x);
      contact.max_x = Math.max(contact.max_x, x);
      contact.min_y = Math.min(contact.min_y, y);
      contact.max_y = Math.max(contact.max_y, y);
    }
  }
  return { centre_x: sum_x / mass, centre_y: sum_y / mass, contact };
}
