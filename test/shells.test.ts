import { expect, test } from "vitest";
import { colours } from "../src/core/catalog";
import { ColourMatcher } from "../src/core/colour_match";
import { default_parameters, generate } from "../src/core/generate";
import { hollow_out, join_loose_bodies } from "../src/core/prepare_volume";
import { empty_cell } from "../src/core/types";
import type { SceneGeometry } from "../src/core/types";
import { scene_bounds, voxelize } from "../src/core/voxelize";
import { boxes_scene } from "./box_machines";
import { check_build } from "./check_build";

const matcher = new ColourMatcher(colours.map((_, index) => index));
const cells_of = (scene: SceneGeometry) => voxelize(scene, scene_bounds(scene), [1, 1, 1], "bricks_and_plates", matcher, 0).grid;

test("overlapping solids with opposite windings have no internal gap", () => {
  const scene = boxes_scene([[0, 0, 0, 80, 80, 64], [32, 0, 0, 80, 80, 64]]);
  for (let at = 12 * 9; at < scene.positions.length; at += 9) {
    const first = scene.positions.slice(at, at + 3);
    scene.positions.copyWithin(at, at + 3, at + 6);
    scene.positions.set(first, at + 3);
  }
  const grid = cells_of({ ...scene, body_solids: [true, true] });
  expect(grid.cells.includes(empty_cell)).toBe(false);
});

test("a thin detail joins only when the source crosses every missing cell", () => {
  const strip = (middle: number) => ({
    nx: 5, ny: 1, nz: 1,
    cells: Int16Array.of(1, 1, empty_cell, empty_cell, 2),
    coverage: Uint8Array.of(255, 255, 25, middle, 46),
  });
  const continuous = strip(30);
  expect(join_loose_bodies(continuous, 1, false).bridged).toBe(1);
  expect(continuous.cells.includes(empty_cell)).toBe(false);
  const broken = strip(0);
  expect(join_loose_bodies(broken, 1, false).bridged).toBe(0);
  expect(broken.cells[3]).toBe(empty_cell);
});

test("two grounded bodies share a base without closing the gap or losing either body", () => {
  const scene = boxes_scene([[0, 0, 0, 10, 10, 10], [20, 0, 0, 10, 10, 10]]);
  const result = generate({ type: "scene", scene }, { ...default_parameters, target_pieces: 200 });
  expect(check_build(result)).toEqual([]);
  expect(result.notes.join(" ")).toMatch(/shared base/);
  expect(result.notes.join(" ")).not.toMatch(/left out/);
  const { nx, ny, pieces } = result.model;
  expect(nx).toBeGreaterThan(2.3 * ny);
  const bodies = pieces.filter((piece) => piece.z >= 2);
  expect(bodies.some((piece) => piece.x < nx / 3 && colours[piece.colour].name === "Red")).toBe(true);
  expect(bodies.some((piece) => piece.x >= nx / 2 && colours[piece.colour].name === "Blue")).toBe(true);
  expect(bodies.every((piece) => piece.x + piece.size_x <= nx / 2 || piece.x > nx / 2)).toBe(true);
});

test("a recess open only underneath stays open, with a solid roof", () => {
  const scene = boxes_scene([
    [0, 0, 64, 160, 160, 16], [0, 0, 0, 16, 160, 64], [144, 0, 0, 16, 160, 64],
    [16, 0, 0, 128, 16, 64], [16, 144, 0, 128, 16, 64],
  ]);
  const grid = cells_of(scene);
  const middle = (z: number) => grid.cells[10 + grid.nx * (10 + grid.ny * z)];
  for (let z = 0; z < 20; z++) expect(middle(z)).toBe(empty_cell);
  for (let z = 20; z < 25; z++) expect(middle(z)).not.toBe(empty_cell);
});

test("hollowing a closed block preserves every exterior cell including the underside", () => {
  const grid = cells_of(boxes_scene([[0, 0, 0, 128, 128, 96]]));
  const { nx, ny, nz, cells } = grid;
  hollow_out(grid, 2, false);
  expect(cells.includes(empty_cell)).toBe(true);
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    if (!x || !y || !z || x === nx - 1 || y === ny - 1 || z === nz - 1) expect(cells[x + nx * (y + ny * z)]).not.toBe(empty_cell);
  }
});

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
