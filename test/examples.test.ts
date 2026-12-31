import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { find_components } from "../src/core/components";
import { default_parameters, generate } from "../src/core/generate";
import { example_settings, read_example, set_base_colours } from "../src/input/load_example";
import { colours } from "../src/core/catalog";
import { orient_scene } from "../src/input/load_model";
import { check_build } from "./check_build";

test.each([["cybertruck", 500, "z"], ["airstream", 500, "y"], ["waverunner", 500, "y"], ["cooler", 500, "y"], ["box", 1000, "y"]] as const)("the %s example is one body and follows the building rules", (name, target_pieces, up) => {
  const scene = find_components(read_example(readFileSync(`src/examples/${name}.bin`)));
  const result = generate({ type: "scene", scene: orient_scene(scene, up, 0) }, { ...default_parameters, target_pieces });
  expect(result.stability.connected).toBe(true);
  expect(check_build(result)).toEqual([]);
});

test.each(Object.entries(example_settings))("%s at the website preset retains its major details", (name, settings) => {
  const scene = find_components(read_example(readFileSync(`src/examples/${name}.bin`)), "bodies");
  if ("suggested" in settings) {
    expect(scene.has_colour).toBe(false);
    expect(scene.body_names).toHaveLength(settings.suggested.length);
    set_base_colours(scene, default_parameters.base_colour, settings.suggested);
  }
  const result = generate({ type: "scene", scene: orient_scene(scene, settings.up, 0) }, { ...default_parameters, target_pieces: settings.detail });
  expect(check_build(result)).toEqual([]);
  expect(result.stability.connected).toBe(true);
  expect(result.notes.join(" ")).not.toContain("loose");
  expect(result.notes.join(" ")).not.toContain("left out");
  const { pieces, nx, ny, nz } = result.model;
  const color = (name: string) => colours.findIndex((item) => item.name === name);
  const count = (name: string) => pieces.filter((piece) => piece.colour === color(name)).length;
  if (name === "box") {
    expect(pieces.filter((p) => p.z + p.size_z === nz).every((p) => p.colour === color("Yellow"))).toBe(true);
    expect(count("Black")).toBeGreaterThan(100);
  } else if (name === "cybertruck") {
    // Wheels at both ends on both sides, and smoke-gray glass above the beltline.
    for (const x of [0.12, 0.88]) for (const y of [0.2, 0.8]) {
      expect(pieces.some((p) => p.z < nz * 0.1 && Math.abs(p.x / nx - x) < 0.13 && Math.abs(p.y / ny - y) < 0.12)).toBe(true);
    }
    expect(pieces.filter((p) => p.z > nz * 0.65 && p.colour === color("Dark Bluish Gray")).length).toBeGreaterThan(10);
  } else if (name === "airstream") {
    // A single outer rail still needs care. The roof and walls should interlock.
    expect(result.stability.weak_joints.length).toBeLessThanOrEqual(1);
    expect(pieces.some((p) => p.z > nz * 0.9 && p.colour === color("White"))).toBe(true);
    expect(count("Black")).toBeGreaterThan(20);
  } else if (name === "waverunner") {
    expect(count("Medium Azure")).toBeGreaterThan(100);
    expect(pieces.some((p) => p.z + p.size_z >= nz - 1 && p.colour === color("Black"))).toBe(true);
  } else {
    expect(count("Blue")).toBeGreaterThan(100);
    expect(count("Light Bluish Gray")).toBeGreaterThan(50);
  }
});
