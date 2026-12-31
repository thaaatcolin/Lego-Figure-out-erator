import { expect, test } from "vitest";
import { colours } from "../src/core/catalog";
import { ColourMatcher } from "../src/core/colour_match";
import { default_parameters, generate } from "../src/core/generate";
import { empty_cell } from "../src/core/types";
import type { SceneGeometry } from "../src/core/types";
import { scene_bounds, voxelize } from "../src/core/voxelize";
import { boxes_scene } from "./box_machines";
import { check_build } from "./check_build";

const matcher = new ColourMatcher(colours.map((_, index) => index));
const cells_of = (scene: SceneGeometry) => voxelize(scene, scene_bounds(scene), [1, 1, 1], "bricks_and_plates", matcher, 0).grid;

/** Walls of 2 mm around an empty space: floor, four sides. */
const thin_box = (width: number, depth: number, height: number) => [
  [0, 0, 0, width, depth, 2], [0, 0, 0, 2, depth, height], [width - 2, 0, 0, 2, depth, height], [0, 0, 0, width, 2, height], [0, depth - 2, 0, width, 2, height],
];

/** Put the first boxes in body 0 and the others in body 1, which has another colour. */
function two_bodies(first: number[][], second: number[][]): SceneGeometry {
  const scene = boxes_scene([...first, ...second]);
  const body_ids = scene.body_ids!.map((body) => (body < first.length ? 0 : 1));
  const colour_values = scene.colours.map((_, index) => (body_ids[Math.floor(index / 9)] === 0 ? [5, 19, 29] : [242, 205, 55])[index % 3]);
  return { ...scene, body_ids, colours: colour_values, body_names: ["Box", "Lid"] };
}

const lid = [[-3, -3, 100, 206, 126, 2], [-3, -3, 88, 2, 126, 14], [201, -3, 88, 2, 126, 14], [-3, -3, 88, 206, 2, 14], [-3, 121, 88, 206, 2, 14]];

test("a closed box with thin walls becomes strong, and the box does not show through its lid", () => {
  const scene = two_bodies(thin_box(200, 120, 99), lid);
  const result = generate({ type: "scene", scene }, { ...default_parameters, sizing: "size", max_width_mm: 206, max_depth_mm: 206, max_height_mm: 206 });
  expect(check_build(result)).toEqual([]);
  expect(result.notes.filter((note) => note.includes("support") || note.includes("loose"))).toEqual([]);
  const { pieces, nz } = result.model;
  const black = colours.findIndex(({ name }) => name === "Black");
  const top = pieces.filter((piece) => piece.z + piece.size_z === nz);
  expect(top.length).toBeGreaterThan(0);
  expect(top.some(({ colour }) => colour === black)).toBe(false);
});

test("an open box stays open", () => {
  const grid = cells_of(boxes_scene(thin_box(160, 160, 96)));
  const middle = (z: number) => grid.cells[10 + grid.nx * (10 + grid.ny * z)];
  expect(middle(0)).not.toBe(empty_cell);
  for (let z = 4; z < grid.nz; z++) expect(middle(z)).toBe(empty_cell);
});

test("a leaning thin wall has no gaps between its layers", () => {
  const scene = boxes_scene([[0, 0, 0, 2, 80, 96], [60, 0, 0, 2, 80, 96], [0, 0, 0, 62, 80, 2]]);
  // Lean the two walls to the outside.
  for (let index = 0; index < scene.positions.length; index += 3) scene.positions[index] += (scene.positions[index] < 30 ? -1 : 1) * scene.positions[index + 2] * 0.2;
  const { nx, ny, nz, cells } = cells_of(scene);
  const filled = (x: number, z: number) => cells[x + nx * (Math.floor(ny / 2) + ny * z)] !== empty_cell;
  for (let z = 0; z + 1 < nz; z++) {
    const joined = [...Array(nx).keys()].filter((x) => filled(x, z) && filled(x, z + 1));
    expect(joined.some((x) => x < nx / 2), `left wall at plate ${z}`).toBe(true);
    expect(joined.some((x) => x >= nx / 2), `right wall at plate ${z}`).toBe(true);
  }
});
