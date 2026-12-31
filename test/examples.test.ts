import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { find_components } from "../src/core/components";
import { default_parameters, generate } from "../src/core/generate";
import { read_example } from "../src/input/load_example";
import { orient_scene } from "../src/input/load_model";
import { check_build } from "./check_build";

test.each([["cybertruck", 500], ["airstream", 500], ["waverunner", 500], ["cooler", 500], ["box", 1000], ["fl_assembly", 500]])("the %s example is one body and follows the building rules", (name, target_pieces) => {
  const scene = find_components(read_example(readFileSync(`src/examples/${name}.bin`)));
  const result = generate({ type: "scene", scene: orient_scene(scene, "y", 0) }, { ...default_parameters, target_pieces });
  expect(result.stability.connected).toBe(true);
  expect(check_build(result)).toEqual([]);
});
