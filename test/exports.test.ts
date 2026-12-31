import { expect, test } from "vitest";
import { element_id_of, parts } from "../src/core/catalog";
import { bricklink_xml, full_csv, ldraw_file, pick_a_brick_csv, rebrickable_csv } from "../src/core/exports";
import { default_parameters, generate } from "../src/core/generate";
import { sample_duck } from "../src/core/samples";
import { from_step_meshes, orient_scene } from "../src/input/load_model";

const result = generate({ type: "scene", scene: sample_duck() }, { ...default_parameters, target_pieces: 200 });
const total = result.model.pieces.length;

test("the 2 x 4 brick has element IDs in most colours", () => {
  const brick = parts.findIndex((part) => part.rebrickable === "3001");
  const ids = Array.from({ length: 45 }, (_, colour) => element_id_of(brick, colour));
  expect(ids.filter((id) => id > 0).length).toBeGreaterThan(30);
});

test("every export lists all pieces", () => {
  const sum = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].reduce((count, match) => count + Number(match[1]), 0);
  expect(sum(bricklink_xml(result.bom), /<MINQTY>(\d+)</g)).toBe(total);
  expect(sum(rebrickable_csv(result.bom), /,(\d+)$/gm)).toBe(total);
  const { csv, missing } = pick_a_brick_csv(result.bom);
  expect(sum(csv, /,(\d+)$/gm) + missing.reduce((count, line) => count + line.quantity, 0)).toBe(total);
  expect(full_csv(result.bom).trim().split("\n").length).toBe(result.bom.length + 1);
});

test("the LDraw file contains each piece once", () => {
  const lines = ldraw_file(result.model, result.root, "duck").split("\r\n");
  expect(lines.filter((line) => /^1 .*\.dat$/.test(line)).length).toBe(total);
});

test("rotation keeps triangles right side out", () => {
  const scene = from_step_meshes([{ attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 2, 0] } }, index: { array: [0, 1, 2] } }]);
  // The normal of the source triangle points to +z. With z up it must stay +z.
  for (const [up, expected] of [["z", [0, 0, 1]], ["-z", [0, 0, -1]], ["y", [0, -1, 0]], ["-y", [0, 1, 0]], ["x", [0, 1, 0]], ["-x", [0, -1, 0]]] as const) {
    const p = orient_scene(scene, up, 0).positions;
    const [a, b] = [[p[3] - p[0], p[4] - p[1], p[5] - p[2]], [p[6] - p[0], p[7] - p[1], p[8] - p[2]]];
    const normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]].map((value) => value / 2 + 0);
    expect(normal).toEqual(expected);
  }
});
