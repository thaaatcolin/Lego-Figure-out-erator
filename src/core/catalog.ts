import data from "./catalog_data.json";
import type { JointPartKind, PartKind } from "./types";

export interface Part {
  rebrickable: string;
  bricklink: string;
  ldraw: string;
  name: string;
  kind: PartKind;
  /** Studs along X at rotation 0. For slopes this is the width across the slope. */
  length: number;
  /** Studs along Y at rotation 0. For slopes this is the run of the slope. */
  width: number;
  height: number;
}

export interface Colour {
  transparent: boolean;
  name: string;
  rgb: [number, number, number];
  rebrickable: number;
  bricklink: number;
  ldraw: number;
}

/** A part and colour combination counts as common when at least this many sets contain it. */
const common_set_count = 40;

export const catalog_timestamp: number = data.timestamp;

export const colours: Colour[] = data.colours.map((entry) => ({
  transparent: entry.name.startsWith("Trans-"),
  name: entry.name,
  rgb: [0, 2, 4].map((offset) => parseInt(entry.rgb.slice(offset, offset + 2), 16)) as [number, number, number],
  rebrickable: entry.rebrickable,
  bricklink: Number(entry.bricklink),
  ldraw: Number(entry.ldraw),
}));

export const parts: Part[] = data.parts.map((entry) => ({ ...entry, kind: entry.kind as PartKind }));

const colour_count = colours.length;
const set_counts = new Int32Array(parts.length * colour_count);
const element_ids = new Int32Array(parts.length * colour_count);
data.parts.forEach((entry, part) => {
  for (const [colour, element_id, set_count] of entry.available) {
    set_counts[part * colour_count + colour] = set_count;
    element_ids[part * colour_count + colour] = element_id;
  }
});

/** A part and color combination observed in the catalog source. */
export function is_available(part: number, colour: number): boolean {
  return set_counts[part * colour_count + colour] > 0;
}

export function is_common(part: number, colour: number): boolean {
  return set_counts[part * colour_count + colour] >= common_set_count;
}

/** LEGO element ID, or 0 when Rebrickable has none. */
export function element_id_of(part: number, colour: number): number {
  return element_ids[part * colour_count + colour];
}

export function find_part(kind: PartKind, length: number, width: number): number {
  return parts.findIndex((part) => part.kind === kind && part.length === length && part.width === width);
}

export function parts_of_kind(kind: PartKind): number[] {
  return parts.flatMap((part, index) => (part.kind === kind ? [index] : []));
}

const joint_kinds: ReadonlySet<PartKind> = new Set<JointPartKind>(["pin_brick", "holed_plate", "round_brick", "turntable_base", "turntable_top", "pin", "bush", "axle"]);
/** Joint parts that sit inside the holes of other parts. They take no cells of their own. */
const inserted_kinds: ReadonlySet<PartKind> = new Set<PartKind>(["turntable_top", "pin", "bush", "axle", "wheel", "tyre", "wheel_axle", "wheel_bush"]);

export function is_joint_part(part: number): boolean {
  return joint_kinds.has(parts[part].kind);
}

export function is_inserted_part(part: number): boolean {
  return inserted_kinds.has(parts[part].kind);
}

/** Colours in which most of the catalog is easy to buy. */
export const common_colours: number[] = colours.flatMap((_, colour) => {
  const normal_parts = parts.flatMap(({kind}, part) => ["brick","plate","tile","slope","cheese_slope","inverted_slope","side_stud_brick"].includes(kind) ? [part] : []);
  const common_parts = normal_parts.filter((part) => is_common(part, colour)).length;
  return common_parts >= normal_parts.length * 0.7 ? [colour] : [];
});

/** Colours that have small bricks. Brick-only designs need them. */
export const brick_colours: number[] = colours.flatMap((_, colour) =>
  is_available(find_part("brick", 1, 1), colour) && is_available(find_part("brick", 2, 1), colour) ? [colour] : [],
);

/**
 * Estimated price of one new piece in US dollars.
 * This is a planning formula, not market data. Import the parts list at a shop for real prices.
 */
export function estimate_unit_cost(part: number, colour: number): number {
  const { kind, length, width } = parts[part];
  const studs = length * width;
  const base: Record<PartKind, number> = {
    brick: 0.05 + 0.025 * studs,
    plate: 0.03 + 0.017 * studs,
    tile: 0.04 + 0.022 * studs,
    slope: 0.05 + 0.025 * studs,
    inverted_slope: 0.06 + 0.03 * studs,
    cheese_slope: 0.04 + 0.02 * studs,
    side_stud_brick: 0.12,
    pin_brick: 0.08,
    holed_plate: 0.2,
    round_brick: 0.12,
    turntable_base: 0.15,
    turntable_top: 0.15,
    pin: 0.03,
    bush: 0.03,
    axle: 0.15,
    round: 0.045 + 0.025 * studs, round_tile: 0.06 + 0.018 * studs, grille: 0.08, cone: 0.09,
    corner: 0.08, wedge: 0.1, bow: 0.07 + 0.024 * studs, arch: 0.17, panel: 0.18, window: 0.26, windscreen: 0.65,
    wheel: 0.34, tyre: 0.65, wheel_axle: 0.12, wheel_bush: 0.06,
  };
  const set_count = set_counts[part * colour_count + colour];
  const rarity = set_count >= common_set_count ? 1 : set_count >= 10 ? 1.5 : 2.5;
  return Math.round(base[kind] * rarity * 1000) / 1000;
}

/** Approximate mass of a piece in grams. A 2 x 4 brick is 2.3 g and a 2 x 4 plate is 1.1 g. */
export function piece_mass(part: number): number {
  const { kind, length, width, height } = parts[part];
  const studs = length * width;
  if (kind === "tyre") return ({ "18977": 1.5, "92402": 3, "56898": 5.5, "55976": 12.7, "32019": 14, "44771": 22, "56907": 34 } as Record<string, number>)[parts[part].rebrickable] ?? 8;
  if (kind === "wheel") return ({ "56145": 4.5, "86652": 7, "49294": 16 } as Record<string, number>)[parts[part].rebrickable] ?? 2.1;
  if (kind === "wheel_axle") return parts[part].rebrickable === "15462" ? 0.95 : 0.65;
  if (kind === "wheel_bush") return 0.12;
  if (kind === "pin") return 0.2;
  if (kind === "bush") return 0.15;
  if (kind === "axle") return 0.055 * height;
  return height === 1 ? 0.14 * studs : 0.1 * studs * height;
}
