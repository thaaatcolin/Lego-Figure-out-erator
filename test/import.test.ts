import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import start_occt from "occt-import-js";
import { colours } from "../src/core/catalog";
import { ColourMatcher } from "../src/core/colour_match";
import { find_components, list_components } from "../src/core/components";
import { sample_duck } from "../src/core/samples";
import { read_example } from "../src/input/load_example";
import { from_step_meshes, load_model } from "../src/input/load_model";
import { import_step } from "../src/input/step_text";
import { step_boxes } from "./step_boxes";

const settings = { linearUnit: "millimeter" };

async function read(text: string) {
  const { meshes, root, colour_names } = import_step(await start_occt(), new TextEncoder().encode(text), settings);
  return find_components(from_step_meshes(meshes, root, colour_names));
}

/** Component name, colour and number of triangles. */
const summary = (scene: Parameters<typeof list_components>[0]) => list_components(scene).map(({ name, rgb, triangles }) => `${name} | ${rgb.join()} | ${triangles}`);

describe("STEP import", () => {
  test("a two-tone body stays closed and removable as a unit in the editor", async () => {
    const loaded = await read(step_boxes([{ name: "Cabin", colour: ["Steel", 180, 186, 190], faces: { 1: ["Glass", 90, 96, 104] } }]));
    const editor = find_components(loaded, "bodies");
    expect(editor.body_solids).toEqual([true]);
    expect(summary(editor)).toEqual(["Cabin | 180,186,190 | 12"]);
    expect(new Set(editor.face_ids).size).toBe(6);
    expect(editor.colours).toEqual(loaded.colours);
  });

  test("unmatched bodies retain native face colors and face ranges even with shared vertices", () => {
    const raw = {
      success: true, root: { name: "", meshes: [0], children: [] },
      meshes: [{
        name: "Panel", attributes: { position: { array: [0,0,0, 1,0,0, 0,1,0, 1,1,0] } },
        index: { array: [0,1,2, 2,1,3] },
        brep_faces: [
          { first: 0, last: 0, color: [1,0,0] as [number, number, number] },
          { first: 1, last: 1, color: [0,0,0.5] as [number, number, number] },
        ],
      }],
    };
    const { meshes } = import_step({ ReadStepFile: () => raw }, new Uint8Array(), settings);
    const scene = from_step_meshes(meshes);
    expect(new Set(scene.face_ids).size).toBe(2);
    expect(Array.from(scene.colours.slice(0, 3))).toEqual([255, 0, 0]);
    expect(Array.from(scene.colours.slice(9, 12))).toEqual([0, 0, 188]);
  });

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
});

test("binary STL keeps Magics facet colors", async () => {
  const buffer = new ArrayBuffer(134);
  new Uint8Array(buffer).set(new TextEncoder().encode("COLOR="));
  const data = new DataView(buffer);
  data.setUint32(80, 1, true);
  data.setFloat32(108, 1, true);
  data.setFloat32(124, 1, true);
  data.setUint16(132, 31 << 5, true);
  const { scene } = await load_model("test.stl", buffer);
  expect(scene.has_colour).toBe(true);
  expect([...scene.colours]).toEqual([0,255,0, 0,255,0, 0,255,0]);
});

test("saturated primaries keep their hue, opaque colors map to themselves and RGB alone never implies glass", () => {
  const matcher = new ColourMatcher(colours.map((_, index) => index));
  expect(colours[matcher.match(255, 0, 0)].name).toBe("Red");
  expect(colours[matcher.match(0, 255, 0)].name).toBe("Bright Green");
  expect(colours[matcher.match(0, 0, 255)].name).toBe("Blue");
  expect(colours[matcher.match(0, 255, 255)].name).toBe("Medium Azure");
  colours.forEach(({ rgb, transparent }, index) => {
    const matched = matcher.match(...rgb);
    if (transparent) expect(colours[matched].transparent).toBe(false);
    else expect(matched).toBe(index);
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
