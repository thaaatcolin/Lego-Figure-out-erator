import { colours, is_available } from "./catalog";

type Lab = [number, number, number];

function to_linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

const linear_table = Float64Array.from({ length: 256 }, (_, channel) => to_linear(channel));

/** Convert sRGB (0..255) to OKLab, where distance follows human perception. */
export function rgb_to_oklab(red: number, green: number, blue: number): Lab {
  const r = linear_table[red];
  const g = linear_table[green];
  const b = linear_table[blue];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const colour_labs = colours.map((colour) => rgb_to_oklab(...colour.rgb));

const neutral_names = ["Black", "White", "Light Bluish Gray", "Dark Bluish Gray"];
const neutral_colours = new Set(colours.flatMap(({ name }, colour) => (neutral_names.includes(name) ? [colour] : [])));

function lab_distance(first: Lab, second: Lab): number {
  return (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2 + (first[2] - second[2]) ** 2;
}

/** The catalog has no equally bright equivalent for many display colors. For
 * saturated samples, compare hue separately so a brighter but unrelated hue
 * doesn't win. Fade back to ordinary OKLab distance near neutral colors. */
function match_distance(source: Lab, target: Lab): number {
  const chroma = Math.hypot(source[1], source[2]);
  const weight = Math.min(1, Math.max(0, (chroma - 0.04) / 0.1));
  const normal = lab_distance(source, target);
  if (weight === 0) return normal;
  const other = Math.hypot(target[1], target[2]);
  const dot = source[1] * target[1] + source[2] * target[2];
  const hue = 2 * (1 - dot / (chroma * Math.max(other, 0.04)));
  const vivid = 0.3 * (source[0] - target[0]) ** 2 + (chroma - other) ** 2 + 0.36 * hue;
  return normal + weight * (vivid - normal);
}

/** Finds the nearest catalog colour among an allowed set. Results are cached at 5 bits per channel. */
export class ColourMatcher {
  private readonly cache = new Int16Array(32768).fill(-1);

  private readonly opaque: number[];

  constructor(readonly allowed: number[]) {
    // An RGB match alone can never establish that the source is see-through.
    const solid = allowed.filter((id) => !colours[id].transparent);
    this.opaque = solid.length ? solid : allowed;
  }

  match(red: number, green: number, blue: number): number {
    const key = ((red >> 3) << 10) | ((green >> 3) << 5) | (blue >> 3);
    if (this.cache[key] < 0) {
      const lab = rgb_to_oklab((red & 248) | (red >> 5), (green & 248) | (green >> 5), (blue & 248) | (blue >> 5));
      this.cache[key] = nearest(lab, this.opaque);
    }
    return this.cache[key];
  }
}

/** Chroma in OKLab below which a colour looks like gray. */
const gray_limit = 0.02;

function nearest(lab: Lab, choices: number[]): number {
  // A gray must stay gray. The nearest colour can be dark green or dark brown, because their brightness fits better.
  const grays = Math.hypot(lab[1], lab[2]) < gray_limit ? choices.filter((colour) => neutral_colours.has(colour)) : [];
  const allowed = grays.length > 0 ? grays : choices;
  let best = allowed[0];
  let best_distance = Infinity;
  for (const colour of allowed) {
    const distance = match_distance(lab, colour_labs[colour]);
    if (distance < best_distance) {
      best_distance = distance;
      best = colour;
    }
  }
  return best;
}

/**
 * Choose the colours that keep the most of the original look. `counts` maps colour index to cell count.
 * The colours in `kept` always stay, also when they are more than `size`.
 */
export function choose_reduced_palette(counts: Map<number, number>, size: number, kept: number[] = []): number[] {
  const candidates = [...counts.keys()];
  const chosen = candidates.filter((colour) => kept.includes(colour));
  const errors = new Map(candidates.map((colour) => [colour, Math.min(Infinity, ...chosen.map((other) => lab_distance(colour_labs[colour], colour_labs[other])))]));
  while (chosen.length < Math.min(size, candidates.length)) {
    let best = -1;
    let best_total = Infinity;
    for (const candidate of candidates) {
      if (chosen.includes(candidate)) continue;
      let total = 0;
      for (const [colour, count] of counts) {
        total += count * Math.min(errors.get(colour)!, lab_distance(colour_labs[colour], colour_labs[candidate]));
      }
      if (total < best_total) {
        best_total = total;
        best = candidate;
      }
    }
    chosen.push(best);
    for (const colour of candidates) {
      errors.set(colour, Math.min(errors.get(colour)!, lab_distance(colour_labs[colour], colour_labs[best])));
    }
  }
  return chosen;
}

/** Replace every colour in the cells with the nearest colour in the palette. */
export function apply_palette(cells: Int16Array, palette: number[]): void {
  const table = colours.map((_, colour) => (palette.includes(colour) ? colour : nearest(colour_labs[colour], palette)));
  for (let index = 0; index < cells.length; index++) {
    if (cells[index] >= 0) cells[index] = table[cells[index]];
  }
}

export function count_colours(cells: Int16Array): Map<number, number> {
  const counts = new Map<number, number>();
  for (const cell of cells) {
    if (cell >= 0) counts.set(cell, (counts.get(cell) ?? 0) + 1);
  }
  return counts;
}

/** The most similar colour in which this part exists. */
export function nearest_available_colour(part: number, colour: number): number {
  if (is_available(part, colour)) return colour;
  const sold = colours.flatMap((_, other) => (is_available(part, other) ? [other] : []));
  // A joint part in a neutral colour is easy to buy, and it does not stand out.
  const neutral = sold.filter((other) => neutral_colours.has(other));
  return nearest(colour_labs[colour], neutral.length > 0 ? neutral : sold);
}

