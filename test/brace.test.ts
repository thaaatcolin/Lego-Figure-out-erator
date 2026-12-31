import { expect, test } from "vitest";
import { brace_overhangs } from "../src/core/brace";
import { colours, find_part, is_available, parts } from "../src/core/catalog";
import { bom_cost, make_bom } from "../src/core/exports";
import { default_parameters } from "../src/core/generate";
import { analyse_stability, build_joints } from "../src/core/stability";
import type { BrickModel, Piece } from "../src/core/types";

const gray = colours.findIndex(({ name }) => name === "Light Bluish Gray");
const black = colours.findIndex(({ name }) => name === "Black");

// A tall stack sits on one end of a shelf. The adjacent column already has
// material at the shelf height, so crossing that seam needs no added volume.
function shelf(mixed: boolean, rotated = false, colour = gray) {
  const pieces: Piece[] = [];
  function put(x: number, z: number, length: number, height: number, c = gray) {
    pieces.push({
      x: rotated ? 0 : x, y: rotated ? x : 0, z,
      size_x: rotated ? 1 : length, size_y: rotated ? length : 1, size_z: height,
      part: find_part(height === 3 ? "brick" : "plate", length, 1),
      facing: 0, group: 0, mounted_on: -1, colour: c,
    });
  }
  put(0, 0, 8, 1);
  put(0, 1, 1, 3);
  put(7, 1, 1, 3);
  put(0, 4, 6, 1);
  put(6, 4, 2, mixed ? 3 : 1, colour);
  for (let z = 5; z < 23; z += 3) put(0, z, 6, 3);
  const model: BrickModel = { nx: rotated ? 1 : 8, ny: rotated ? 8 : 1, nz: 23, pieces, joints: [] };
  const links = build_joints(model);
  return { model, links, stability: analyse_stability(model, links), cost: bom_cost(make_bom(pieces)) };
}

function material({ pieces }: BrickModel): string[] {
  const cells: string[] = [];
  for (const p of pieces) {
    expect(is_available(p.part, p.colour)).toBe(true);
    expect(parts[p.part].height).toBe(p.size_z);
    expect([parts[p.part].width, parts[p.part].length].sort()).toEqual([p.size_x, p.size_y].sort());
    for (let z = p.z; z < p.z + p.size_z; z++) {
      for (let y = p.y; y < p.y + p.size_y; y++) {
        for (let x = p.x; x < p.x + p.size_x; x++) cells.push([x, y, z, p.colour].join("/"));
      }
    }
  }
  return cells.sort();
}

test.each([[false, false], [true, false], [false, true], [true, true]])("crossing the seam keeps all cells, mixed=%s rotated=%s", (mixed, rotated) => {
  const original = shelf(mixed, rotated);
  const before = material(original.model);
  expect(original.stability.connected).toBe(true);
  expect(original.stability.weak_joints.length).toBeGreaterThan(0);
  const result = brace_overhangs(original, default_parameters);
  expect(result.stability.connected).toBe(true);
  expect(result.stability.weak_joints).toEqual([]);
  expect(material(result.model)).toEqual(before);
  expect(material(original.model)).toEqual(before);
  expect(result.cost).toBeCloseTo(bom_cost(make_bom(result.model.pieces)), 6);
  expect(result.links).toEqual(build_joints(result.model));
});

test("no changes across colors or for moving, mounted or over-budget replacements", () => {
  const different = shelf(false, false, black);
  expect(brace_overhangs(different, default_parameters)).toBe(different);
  const costly = shelf(true);
  expect(brace_overhangs(costly, { ...default_parameters, sizing: "cost", max_cost: costly.cost })).toBe(costly);
  const moving = shelf(false);
  moving.model.pieces[0].group = 1;
  expect(brace_overhangs(moving, default_parameters)).toBe(moving);
  const mounted = shelf(false);
  mounted.model.pieces[1].mounted_on = 0;
  expect(brace_overhangs(mounted, default_parameters)).toBe(mounted);
});
