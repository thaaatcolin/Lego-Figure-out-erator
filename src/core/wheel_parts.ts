import { parts } from "./catalog";
import { plate_height_mm, stud_pitch_mm } from "./types";
import type { Piece } from "./types";

/** Dimensions in mm. A Technic 1×2 bearing accepts an axle with the stop on the inboard side.
 * Its hole center is 14 LDraw units above the bearing bottom. Each radius lands on a plate grid. */
export const hole_height = 5.6;
const part = (code: string) => parts.findIndex(p => p.rebrickable === code);
export const bearing = part("3700");
export const half_bush = part("32123b");
export const wheel_sets = [
  { tyre: part("92402"), wheel: part("18976"), axle: part("24316"), diameter: 30.4, width: 14, rim: 18, rim_width: 12, length: 24 },
  { tyre: part("56898"), wheel: part("56904"), axle: part("24316"), diameter: 43.2, width: 14, rim: 30.4, rim_width: 14, length: 24 },
  { tyre: part("55976"), wheel: part("56145"), axle: part("87083"), diameter: 56, width: 26, rim: 30.4, rim_width: 20, length: 32 },
  { tyre: part("18977"), wheel: part("18976"), axle: part("24316"), diameter: 24, width: 12, rim: 18, rim_width: 12, length: 24 },
  { tyre: part("32019"), wheel: part("86652"), axle: part("24316"), diameter: 62.4, width: 20, rim: 37, rim_width: 18, length: 24 },
  { tyre: part("44771"), wheel: part("49294"), axle: part("15462"), diameter: 68.8, width: 36, rim: 56, rim_width: 34, length: 40 },
  { tyre: part("56907"), wheel: part("49294"), axle: part("15462"), diameter: 81.6, width: 36, rim: 56, rim_width: 34, length: 40 },
];

export type WheelSet = typeof wheel_sets[number];
export const needs_spacer = (set: WheelSet) => set.wheel === part("18976");
export const equipment = (id: number) => wheel_sets.find(s => id === s.tyre || id === s.wheel || id === s.axle || id === half_bush);

/** Hardware coordinates are relative to the host brick. In the model the axle, rim and tyre
 * carry its logical cell address. Rendering, clearance, balance and LDraw use these offsets. */
export function wheel_dimensions(part: number, wheel_set?: number) {
  const set = equipment(wheel_set ?? part)!;
  const axle = set.axle === part;
  const tyre = set.tyre === part;
  const spacer = part === half_bush;
  const offset = spacer ? -6 : axle ? set.length / 2 - 4.8 - (needs_spacer(set) ? 4 : 0) : needs_spacer(set) ? 14 : 4 + set.width / 2 + 0.8;
  const width = spacer ? 4 : axle ? set.length : tyre ? set.width : set.rim_width;
  const radius = spacer ? 3.6 : axle ? 3.2 : (tyre ? set.diameter : set.rim) / 2;
  return { offset, width, radius, set };
}

export function hardware_bounds(piece: Piece) {
  const { offset, width, radius } = wheel_dimensions(piece.part, piece.wheel_set);
  const ax = piece.facing % 2;
  const centre = [(piece.x + piece.size_x / 2) * stud_pitch_mm, (piece.y + piece.size_y / 2) * stud_pitch_mm, piece.z * plate_height_mm + hole_height];
  centre[ax] += offset * (piece.facing < 2 ? 1 : -1);
  const half = [radius, radius, radius];
  half[ax] = width / 2;
  return { centre, low: centre.map((v, i) => v - half[i]), high: centre.map((v, i) => v + half[i]) };
}
