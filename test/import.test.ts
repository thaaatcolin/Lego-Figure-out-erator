import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import start_occt from "occt-import-js";
import { colours } from "../src/core/catalog";
import { ColourMatcher } from "../src/core/colour_match";
import { find_components, list_components } from "../src/core/components";
import { sample_duck } from "../src/core/samples";
import { read_example } from "../src/input/load_example";
import { from_step_meshes } from "../src/input/load_model";
import { import_step } from "../src/input/step_text";
import { step_boxes } from "./step_boxes";

const settings = { linearUnit: "millimeter" };

async function read(text: string, piece_size?: number) {
  const { meshes, root, colour_names } = await import_step(start_occt, new TextEncoder().encode(text), settings, piece_size);
  return find_components(from_step_meshes(meshes, root, colour_names));
}

/** Component name, colour and number of triangles. */
const summary = (scene: Parameters<typeof list_components>[0]) => list_components(scene).map(({ name, rgb, triangles }) => `${name} | ${rgb.join()} | ${triangles}`);

describe("STEP import", () => {
  test("a solid with faces in two colours becomes one component per appearance", async () => {
    const scene = await read(step_boxes([{ name: "Cabin", colour: ["Steel", 180, 186, 190], faces: { 1: ["Glass; smoked", 90, 96, 104] } }]));
    expect(summary(scene).sort()).toEqual(["Glass; smoked (Cabin) | 90,96,104 | 2", "Steel (Cabin) | 180,186,190 | 10"]);
    expect(new Set(scene.face_ids).size).toBe(6);
  });

  test("the face keeps its colour at its own place", async () => {
    for (const face of [0, 5]) {
      const scene = await read(step_boxes([{ name: "Box", colour: ["", 10, 10, 10], faces: { [face]: ["", 255, 0, 0] } }]));
      const painted = list_components(scene).find(({ rgb }) => rgb[0] === 255)!;
      // Face 0 is the low side of x. Face 5 is the high side of z.
      expect(painted.size.map(Math.round)).toEqual(face === 0 ? [0, 10, 10] : [10, 10, 0]);
      expect(Math.round(painted.low[face === 0 ? 0 : 2])).toBe(face === 0 ? 0 : 10);
    }
  });

  test("bodies with the same number of faces do not swap their colours", async () => {
    const scene = await read(step_boxes([{ name: "First", colour: ["", 255, 0, 0] }, { name: "Second", colour: ["", 0, 0, 255] }, { name: "Third", faces: { 2: ["", 0, 255, 0] } }]));
    const parts = summary(scene);
    expect(parts).toContain("First | 255,0,0 | 12");
    expect(parts).toContain("Second | 0,0,255 | 12");
    expect(parts.some((part) => part.includes("(Third)") && part.includes("| 0,255,0 | 2"))).toBe(true);
  });

  test("each shell of a surface model keeps its name and colour", async () => {
    const shells = [{ faces: [0, 1, 2], colour: ["", 0, 255, 0] as [string, number, number, number] }, { faces: [3], colour: ["", 255, 0, 0] as [string, number, number, number] }];
    const scene = await read(step_boxes([{ name: "Plate", colour: ["", 0, 0, 255] }, { name: "Hood", shells }]));
    expect(summary(scene)).toEqual(["Plate | 0,0,255 | 12", "Hood | 0,255,0 | 6", "Hood | 255,0,0 | 2"]);
  });

  test("a file in pieces gives the same model", async () => {
    const text = step_boxes([{ name: "First", colour: ["", 255, 0, 0] }, { name: "Second", colour: ["", 0, 0, 255] }, { name: "Third", faces: { 2: ["", 0, 255, 0] } }]);
    const [whole, divided] = [await read(text), await read(text, 1)];
    expect(list_components(divided).map(({ name, rgb, triangles, low, size }) => ({ name, rgb, triangles, low, size }))).toEqual(list_components(whole).map(({ name, rgb, triangles, low, size }) => ({ name, rgb, triangles, low, size })));
  });
});

test("the Cybertruck example has its glass, steel and trim as separate components", () => {
  const names = list_components(find_components(read_example(readFileSync("src/examples/cybertruck.bin")))).map(({ name }) => name);
  for (const part of ["Glass - Smoked", "Stainless Steel", "ABS - Black"]) expect(names.some((name) => name.startsWith(part))).toBe(true);
  expect(names.filter((name) => name.startsWith("Cybertruck Tire"))).toHaveLength(4);
});

test("neutral colours stay neutral", () => {
  const matcher = new ColourMatcher(colours.map((_, colour) => colour));
  const name = (...rgb: [number, number, number]) => colours[matcher.match(...rgb)].name;
  for (const dark of [0, 20, 26, 34]) expect(name(dark, dark, dark)).toBe("Black");
  for (const middle of [76, 90, 110]) expect(name(middle, middle, middle)).toBe("Dark Bluish Gray");
  for (const light of [150, 172, 186]) expect(name(light, light, light)).toBe("Light Bluish Gray");
  expect(name(182, 186, 190)).toBe("Light Bluish Gray");
  expect(name(90, 96, 104)).toBe("Dark Bluish Gray");
});

test("the duck has separate eyes", () => {
  expect(list_components(find_components(sample_duck())).map(({ name }) => name)).toEqual(["Body", "Tail", "Head", "Right eye", "Left eye", "Beak"]);
});
