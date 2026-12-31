import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { colours, find_part } from "../src/core/catalog";
import { find_components } from "../src/core/components";
import { FaceFinder } from "../src/core/faces";
import { match_glazing, material_regions } from "../src/core/features";
import { lid_body, mend_floor } from "../src/core/lids";
import { join_loose_bodies } from "../src/core/prepare_volume";
import { analyse_stability, build_joints } from "../src/core/stability";
import { empty_cell } from "../src/core/types";
import type { BrickModel, Piece, SceneGeometry } from "../src/core/types";
import { read_example } from "../src/input/load_example";
import { orient_scene } from "../src/input/load_model";
import { colour_family } from "../src/ui/colour_picker";

const id = (name: string) => colours.findIndex(c => c.name === name);

test("the largest Cybertruck material excludes glass, black trim and lenses on the same CAD solid", () => {
  const scene = find_components(read_example(readFileSync("src/examples/cybertruck.bin")), "bodies");
  const { regions, by_body, ids } = material_regions(scene);
  const [primary, ...others] = by_body[0].map(index => regions[index]);
  expect(primary.name).toBe("Stainless Steel");
  expect(others.map(m => m.name)).toEqual(expect.arrayContaining(["Glass - Smoked", "ABS - Black", "Red"]));
  expect(scene.part_ids).toBe(scene.body_ids);
  scene.paint = new Int16Array(scene.positions.length / 9).fill(-1);
  for (const t of primary.triangles) scene.paint[t] = id("Red");
  const build = match_glazing(scene);
  for (const region of others) {
    expect(region.triangles.every(t => ids![t] !== by_body[0][0] && scene.part_ids![t] === 0 && scene.paint![t] === -1)).toBe(true);
    expect(region.triangles.every(t => build.glazing![t] === (region.name === "Glass - Smoked" ? id("Trans-Black") : -1))).toBe(true);
  }
  expect(primary.triangles.every(t => build.paint![t] === id("Red"))).toBe(true);
});

function panels(): SceneGeometry {
  // A 2×1 rectangle, the same panel reflected and turned with a new triangulation,
  // and a 4×0.5 panel. Each body reuses the same CAD face number.
  const positions = Float32Array.of(
    0,0,0, 2,0,0, 2,1,0,   0,0,0, 2,1,0, 0,1,0,
    5,0,0, 5,0,2, 5,1,0,   5,1,0, 5,0,2, 5,1,2,
    8,0,0, 12,0,0, 12,0.5,0,   8,0,0, 12,0.5,0, 8,0.5,0,
  );
  return find_components({
    positions, colours: new Uint8Array(positions.length).fill(47), has_colour: true,
    uvs: new Float32Array(), textures: [], texture_indices: new Int16Array(6).fill(-1),
    body_ids: Uint16Array.of(0,0,1,1,2,2), body_names: ["BodyWork / Side_glass.1", "Trim", "Glass"],
    face_ids: new Uint32Array(6).fill(7),
  }, "bodies");
}

test("matching faces survive reorientation and changed diagonals, and reject unrelated equal-area rectangles", () => {
  const finder = new FaceFinder(panels());
  expect(finder.face_of(0, 20, { mode: "shape" })).toEqual([0,1,2,3]);
  expect(finder.face_of(0, 20, { mode: "shape", same_body: true })).toEqual([0,1]);
  expect(finder.face_of(0, 20, { mode: "shape", removed: new Set([1]) })).toEqual([0,1]);
});

test("glazing follows a uniform component name, preserving user paint, mixed frames and same-color trim", () => {
  const source = panels();
  source.colours.fill(205, 5 * 9);
  source.paint = new Int16Array(6).fill(-1);
  source.paint[0] = id("Trans-Red");
  const matched = match_glazing(source);
  expect([...matched.glazing!]).toEqual([-1, id("Trans-Black"), -1, -1, -1, -1]);
  expect(matched.paint![0]).toBe(id("Trans-Red"));
  expect(source.paint[1]).toBe(-1);
});

test("every color has one family and the two dark glazing colors keep distinct RGB and export identifiers", () => {
  const families = colours.map((_, i) => colour_family(i));
  expect(new Set(families)).toEqual(new Set(["Neutral", "Warm", "Cool", "Transparent"]));
  for (const [i, c] of colours.entries()) expect(families[i] === "Transparent").toBe(c.transparent);
  for (const name of ["Black", "White", "Dark Bluish Gray"]) expect(families[id(name)]).toBe("Neutral");
  expect(families[id("Red")]).toBe("Warm");
  expect(families[id("Yellowish Green")]).toBe("Cool");
  const black = colours[id("Trans-Black")], brown = colours[id("Trans-Brown")];
  expect(black.rgb).toEqual([33,33,33]);
  for (const key of ["rgb","ldraw","bricklink","rebrickable"] as const) expect(black[key]).not.toEqual(brown[key]);
});

test("a manually specified lid still needs matching geometry and a vertical lift direction", () => {
  const raw = find_components(read_example(readFileSync("src/examples/box.bin")), "bodies");
  raw.body_names = raw.part_names = ["Lower", "Upper"];
  const upright = orient_scene(raw, "y", 0);
  expect(lid_body(upright)).toBeUndefined();
  expect(lid_body({ ...upright, lid_id: 1 })).toBe(1);
  expect(lid_body({ ...upright, lid_id: 0 })).toBeUndefined();
  expect(lid_body({ ...raw, lid_id: 1 })).toBeUndefined();
});

test("the low floor fills a lost stud but keeps protected drains and wider openings", () => {
  const nx = 9, ny = 5, nz = 8, count = nx*ny*nz;
  const cells = new Int16Array(count).fill(empty_cell);
  const features = new Uint8Array(count);
  const grid = { nx,ny,nz,cells,features,coverage: new Uint8Array(count) };
  cells.fill(0, 0, nx*ny);
  const row = 2*nx;
  for (const x of [1,3,5,6]) cells[row+x] = empty_cell;
  features[row+3] = 1;
  expect(mend_floor(grid, 0)).toBe(1);
  expect([1,3,5,6].map(x => cells[row+x])).toEqual([0,empty_cell,empty_cell,empty_cell]);
  expect(cells.slice(nx*ny).every(c => c === empty_cell)).toBe(true);
});

test("a protected island stays present when protected air blocks every bridge", () => {
  const grid = { nx: 4, ny: 1, nz: 1, cells: Int16Array.of(0,0,empty_cell,0),
    coverage: new Uint8Array(4).fill(255), features: Uint8Array.of(0,0,1,2) };
  expect(join_loose_bodies(grid,1,false)).toMatchObject({ bridged: 0, dropped: 0 });
  expect([...grid.cells]).toEqual([0,0,empty_cell,0]);
});

test("a seated lid cannot conceal two disconnected halves of the tub", () => {
  const plate = (x: number, z: number, size_x: number): Piece => ({
    part: find_part("plate", size_x, 1), x, y:0, z, size_x, size_y:1, size_z:1, facing:0,
    mounted_on:-1, group:0, colour:0,
  });
  const model: BrickModel = { nx:2, ny:1, nz:2, pieces:[plate(0,0,1),plate(1,0,1),plate(0,1,2)], joints:[] };
  const joints = build_joints(model);
  expect(analyse_stability(model, joints).connected).toBe(true);
  model.pieces[2].section = "lid";
  expect(analyse_stability(model, joints).connected).toBe(false);
});
