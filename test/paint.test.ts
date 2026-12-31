import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { colours, is_available } from "../src/core/catalog";
import { find_components } from "../src/core/components";
import { FaceFinder } from "../src/core/faces";
import { default_parameters, generate } from "../src/core/generate";
import { recolour_pieces, restore_colours } from "../src/core/recolour";
import { sample_duck } from "../src/core/samples";
import type { GenerationResult, SceneGeometry } from "../src/core/types";
import { read_example } from "../src/input/load_example";
import { check_build } from "./check_build";

const colour_named = (name: string) => colours.findIndex((colour) => colour.name === name);
const [red, blue, yellow] = ["Red", "Blue", "Yellow"].map(colour_named);

/** A cube of two triangles per side. The sides are: low z, high z, low y, high y, low x, high x. */
function cube(has_colour = false): SceneGeometry {
  const corner = (bits: number) => [bits & 1 ? 10 : 0, bits & 2 ? 10 : 0, bits & 4 ? 10 : 0];
  const sides = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions = Float32Array.from(sides.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap(corner)));
  return { positions, colours: new Uint8Array(positions.length).fill(160), uvs: new Float32Array(0), texture_indices: new Int16Array(12).fill(-1), textures: [], has_colour };
}

const small = { ...default_parameters, target_pieces: 150, base_colour: red };
const share = ({ model }: GenerationResult, colour: number) => model.pieces.filter((piece) => piece.colour === colour).length / model.pieces.length;

describe("faces", () => {
  test("a sharp edge ends a face of a mesh", () => {
    const finder = new FaceFinder(cube());
    expect(finder.is_exact).toBe(false);
    expect(finder.face_of(3, 25)).toEqual([2, 3]);
    expect(finder.face_of(3, 90)).toHaveLength(12);
  });

  test("a STEP example keeps its CAD faces, and a mesh does not have them", () => {
    const read = (name: string) => find_components(read_example(readFileSync(`src/examples/${name}.bin`)));
    expect(new FaceFinder(read("cooler")).is_exact).toBe(true);
    expect(new FaceFinder(sample_duck()).is_exact).toBe(false);
  });
});

describe("paint on the source", () => {
  test.each([false, true])("a painted face gets its colour and the rest keeps its own, file colour %s", (has_colour) => {
    const paint = new Int16Array(12).fill(-1).fill(blue, 2, 4);
    const result = generate({ type: "scene", scene: { ...cube(has_colour), paint } }, small);
    expect(check_build(result)).toEqual([]);
    const { pieces, nz } = result.model;
    const top = pieces.filter((piece) => piece.z + piece.size_z === nz);
    expect(top.length).toBeGreaterThan(0);
    expect(top.every(({ colour }) => colour === blue)).toBe(true);
    expect(share(result, blue)).toBeLessThan(0.6);
  });

  test("a reduced palette keeps the painted colours", () => {
    const paint = new Int16Array(12).fill(-1).fill(blue, 2, 4).fill(yellow, 4, 6);
    const result = generate({ type: "scene", scene: { ...cube(), paint } }, { ...small, colour_mode: "reduced", colour_count: 1 });
    expect(share(result, blue)).toBeGreaterThan(0);
    expect(share(result, yellow)).toBeGreaterThan(0);
  });
});

describe("paint on the bricks", () => {
  test("the parts list follows, and undo gives the first build back", () => {
    const result = generate({ type: "scene", scene: cube() }, small);
    const first = structuredClone(result);
    const ids = result.model.pieces.flatMap((piece, id) => (piece.colour === red ? [id] : []));
    const before = recolour_pieces(result, ids, blue);
    expect(before.length).toBe(ids.filter((id) => is_available(result.model.pieces[id].part, blue)).length);
    expect(before.length).toBeGreaterThan(0);
    expect(check_build(result)).toEqual([]);
    expect(result.bom.filter(({ colour }) => colour === blue).reduce((sum, { quantity }) => sum + quantity, 0)).toBe(before.length);
    restore_colours(result, before);
    expect(result).toEqual(first);
  });
});
