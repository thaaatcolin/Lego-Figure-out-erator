import { ColourMatcher, rgb_to_oklab } from "./colour_match";
import { colours } from "./catalog";
import { empty_cell, hidden_cell } from "./types";
import type { DesignParameters, RasterImage, VoxelGrid } from "./types";

const relief_levels = 6;
const backing_plates = 2;

/** Return a copy where the background is transparent. Fills inward from the border while colours stay similar. */
export function remove_background(image: RasterImage): RasterImage {
  const { width, height } = image;
  const data = new Uint8ClampedArray(image.data);
  let transparent = 0;
  for (let index = 3; index < data.length; index += 4) if (data[index] < 128) transparent++;
  if (transparent > width * height * 0.02) return { width, height, data };

  const lab_at = (pixel: number) => rgb_to_oklab(data[4 * pixel], data[4 * pixel + 1], data[4 * pixel + 2]);
  const border: number[] = [];
  for (let x = 0; x < width; x++) border.push(x, x + width * (height - 1));
  for (let y = 1; y < height - 1; y++) border.push(width * y, width - 1 + width * y);
  const channels = [0, 1, 2].map((channel) => border.map((pixel) => lab_at(pixel)[channel]).sort((a, b) => a - b));
  const background = channels.map((values) => values[values.length >> 1]);
  const is_background = (pixel: number) => {
    const lab = lab_at(pixel);
    return Math.hypot(lab[0] - background[0], lab[1] - background[1], lab[2] - background[2]) < 0.09;
  };
  const visited = new Uint8Array(width * height);
  const stack: number[] = [];
  const visit = (pixel: number) => {
    if (visited[pixel] || !is_background(pixel)) return;
    visited[pixel] = 1;
    data[4 * pixel + 3] = 0;
    stack.push(pixel);
  };
  border.forEach(visit);
  while (stack.length > 0) {
    const pixel = stack.pop()!;
    const x = pixel % width;
    if (x > 0) visit(pixel - 1);
    if (x < width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel < width * (height - 1)) visit(pixel + width);
  }
  return { width, height, data };
}

/** Cut away fully transparent margins. */
export function crop_to_content(image: RasterImage): RasterImage {
  let [left, top, right, bottom] = [image.width, image.height, -1, -1];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[4 * (x + image.width * y) + 3] < 128) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) throw new Error("The image is empty after background removal. Turn off background removal.");
  const width = right - left + 1;
  const height = bottom - top + 1;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = 4 * (left + image.width * (top + y));
    data.set(image.data.subarray(start, start + 4 * width), 4 * width * y);
  }
  return { width, height, data };
}

interface ResampledImage {
  columns: number;
  rows: number;
  /** RGB per cell, 0..255. Row 0 is the top of the picture. */
  rgb: Float32Array;
  coverage: Float32Array;
}

/** Integrate the area of each pixel under a cell. Fractional edge pixels keep
 * the two sides of a symmetric image symmetric, even at non-integer scales. */
function resample(image: RasterImage, columns: number, rows: number): ResampledImage {
  const rgb = new Float32Array(columns * rows * 3);
  const coverage = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    const start_y = row * image.height / rows;
    const end_y = (row + 1) * image.height / rows;
    for (let column = 0; column < columns; column++) {
      const start_x = column * image.width / columns;
      const end_x = (column + 1) * image.width / columns;
      const sum = [0, 0, 0];
      let opaque = 0;
      for (let y = Math.floor(start_y); y < end_y; y++) {
        const height = Math.min(y + 1, end_y) - Math.max(y, start_y);
        for (let x = Math.floor(start_x); x < end_x; x++) {
          const pixel = 4 * (x + image.width * y);
          const width = Math.min(x + 1, end_x) - Math.max(x, start_x);
          const alpha = height * width * image.data[pixel + 3] / 255;
          opaque += alpha;
          for (let channel = 0; channel < 3; channel++) sum[channel] += alpha * image.data[pixel + channel];
        }
      }
      const cell = column + columns * row;
      coverage[cell] = opaque / ((end_y - start_y) * (end_x - start_x));
      for (let channel = 0; channel < 3; channel++) rgb[3 * cell + channel] = opaque > 0 ? sum[channel] / opaque : 255;
    }
  }
  return { columns, rows, rgb, coverage };
}

/** Match each cell to a brick colour. Dithering spreads the colour error to the next cells. */
function quantize(picture: ResampledImage, matcher: ColourMatcher, dither: boolean): Int16Array {
  const { columns, rows } = picture;
  const rgb = Float32Array.from(picture.rgb);
  const result = new Int16Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const cell = column + columns * row;
      const wanted = [0, 1, 2].map((channel) => Math.round(Math.min(255, Math.max(0, rgb[3 * cell + channel]))));
      const colour = matcher.match(wanted[0], wanted[1], wanted[2]);
      result[cell] = colour;
      if (!dither) continue;
      for (const [step_x, step_y, share] of [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]]) {
        const next_x = column + step_x;
        const next_y = row + step_y;
        if (next_x < 0 || next_x >= columns || next_y >= rows) continue;
        for (let channel = 0; channel < 3; channel++) {
          // A reduced share keeps flat areas calm.
          rgb[3 * (next_x + columns * next_y) + channel] += 0.75 * share * (wanted[channel] - colours[colour].rgb[channel]);
        }
      }
    }
  }
  return result;
}

/** Build cells from a prepared picture. `width_studs` sets the scale. */
/** `rows` counts studs for a flat picture and plates for a standing picture. */
export function image_to_grid(image: RasterImage, columns: number, rows: number, parameters: DesignParameters, matcher: ColourMatcher): VoxelGrid {
  return parameters.image_mode === "standing"
    ? standing_grid(image, columns, rows, parameters, matcher)
    : flat_grid(image, columns, rows, parameters, matcher);
}

function flat_grid(image: RasterImage, columns: number, wanted_rows: number, parameters: DesignParameters, matcher: ColourMatcher): VoxelGrid {
  const nx = Math.max(2, columns);
  const ny = Math.max(2, wanted_rows);
  const picture = resample(image, nx, ny);
  const picture_colours = quantize(picture, matcher, parameters.dither);
  const unit = parameters.piece_style === "bricks" ? 3 : 1;
  const backing = parameters.piece_style === "bricks" ? 3 : backing_plates;
  const is_relief = parameters.image_mode === "relief";
  const nz = backing + unit * (is_relief ? relief_levels : 1);
  const cells = new Int16Array(nx * ny * nz).fill(empty_cell);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const cell = x + nx * (ny - 1 - y);
      if (picture.coverage[cell] < 0.5) continue;
      const lightness = rgb_to_oklab(...([0, 1, 2].map((channel) => Math.round(picture.rgb[3 * cell + channel])) as [number, number, number]))[0];
      const level = is_relief ? 1 + Math.min(relief_levels - 1, Math.floor(lightness * relief_levels)) : 1;
      for (let z = 0; z < backing + unit * level; z++) {
        cells[x + nx * (y + ny * z)] = z < backing ? hidden_cell : picture_colours[cell];
      }
    }
  }
  const grid = { nx, ny, nz, cells, coverage: Uint8Array.from(cells, (value) => (value === empty_cell ? 0 : 255)) };
  hide_buried_cells(grid);
  return grid;
}

function standing_grid(image: RasterImage, columns: number, wanted_plates: number, parameters: DesignParameters, matcher: ColourMatcher): VoxelGrid {
  const nx = Math.max(1, columns);
  const unit = parameters.piece_style === "bricks" ? 3 : 1;
  const rows = Math.max(1, Math.round(wanted_plates / unit));
  const nz = rows * unit;
  const ny = Math.max(1, Math.round(parameters.image_depth_studs));
  const picture = resample(image, nx, rows);
  const picture_colours = quantize(picture, matcher, false);
  const cells = new Int16Array(nx * ny * nz).fill(empty_cell);
  const coverage = new Uint8Array(cells.length);
  for (let z = 0; z < nz; z++) {
    const row = rows - 1 - Math.floor(z / unit);
    for (let x = 0; x < nx; x++) {
      const cell = x + nx * row;
      for (let y = 0; y < ny; y++) {
        const index = x + nx * (y + ny * z);
        coverage[index] = Math.round(255 * picture.coverage[cell]);
        if (picture.coverage[cell] >= 0.5) cells[index] = picture_colours[cell];
      }
    }
  }
  const grid = { nx, ny, nz, cells, coverage };
  hide_buried_cells(grid);
  return grid;
}

/** Mark filled cells with six filled neighbours as hidden. The bottom of the model counts as visible. */
export function hide_buried_cells({ nx, ny, nz, cells }: VoxelGrid): void {
  const layer = nx * ny;
  const buried: number[] = [];
  for (let z = 1; z < nz - 1; z++) {
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        const index = x + nx * y + layer * z;
        if (cells[index] === empty_cell) continue;
        const open = [1, -1, nx, -nx, layer, -layer].some((step) => cells[index + step] === empty_cell);
        if (!open) buried.push(index);
      }
    }
  }
  for (const index of buried) cells[index] = hidden_cell;
}
