import { describe, expect, test } from "vitest";
import { parts } from "../src/core/catalog";
import { default_parameters, generate } from "../src/core/generate";
import { sample_duck, sample_house } from "../src/core/samples";
import type { DesignParameters, Source } from "../src/core/types";
import { check_build } from "./check_build";

const duck: Source = { type: "scene", scene: sample_duck() };
const house: Source = { type: "scene", scene: sample_house() };

const cases: [string, Source, Partial<DesignParameters>][] = [
  ["duck, defaults", duck, {}],
  ["duck, bricks only", duck, { piece_style: "bricks", use_slopes: false, target_pieces: 200 }],
  ["duck, every technique", duck, { target_pieces: 1200, use_tiles: true, use_side_studs: true }],
  ["duck, solid and strong", duck, { hollow: false, stability: "strong", target_pieces: 400 }],
  ["duck, thin shell", duck, { shell_studs: 1, reinforce: false, target_pieces: 800 }],
  ["duck, common colours", duck, { colour_mode: "common", target_pieces: 300 }],
  ["duck, two colours", duck, { colour_mode: "reduced", colour_count: 2, target_pieces: 300 }],
  ["duck, very small", duck, { target_pieces: 30 }],
  ["house, defaults", house, {}],
  ["house, side tiles and a base", house, { use_side_studs: true, use_tiles: true, base_plate: "always" }],
  ["house, bricks only", house, { piece_style: "bricks", use_slopes: false }],
];

describe("3D sources give a valid build", () => {
  test.each(cases)("%s", (_, source, changes) => {
    const result = generate(source, { ...default_parameters, ...changes });
    expect(check_build(result)).toEqual([]);
    expect(result.stability.connected).toBe(true);
  });
});

test("bricks only ignores enabled advanced options even outside the UI", () => {
  const result = generate(duck, { ...default_parameters, piece_style: "bricks", use_slopes: true, use_side_studs: true, use_tiles: true });
  expect(result.model.pieces.every(p => parts[p.part].kind === "brick")).toBe(true);
  expect(check_build(result)).toEqual([]);
});

describe("limits", () => {
  test("the piece target is met within 15 percent", () => {
    const { model } = generate(duck, { ...default_parameters, target_pieces: 600 });
    expect(Math.abs(model.pieces.length / 600 - 1)).toBeLessThan(0.15);
  });

  test("the cost ceiling is never passed", () => {
    for (const max_cost of [15, 40]) expect(generate(house, { ...default_parameters, sizing: "cost", max_cost }).cost).toBeLessThanOrEqual(max_cost);
  });

  test.each([false, true])("the size limits hold, side tiles %s", (use_side_studs) => {
    const { size_mm } = generate(house, { ...default_parameters, sizing: "size", max_width_mm: 150, max_depth_mm: 120, max_height_mm: 140, use_side_studs, use_tiles: true });
    expect(size_mm[0]).toBeLessThanOrEqual(150);
    expect(size_mm[1]).toBeLessThanOrEqual(120);
    expect(size_mm[2]).toBeLessThanOrEqual(140);
  });

  test("a hollow build uses less material than a solid build", () => {
    const size = { sizing: "size", max_width_mm: 240, max_depth_mm: 240, max_height_mm: 240 } as const;
    const mass = (hollow: boolean) => generate(duck, { ...default_parameters, ...size, hollow }).stability.mass_grams;
    expect(mass(true)).toBeLessThan(0.85 * mass(false));
  });

  test("the same seed gives the same model", () => {
    const run = () => JSON.stringify(generate(duck, { ...default_parameters, target_pieces: 200 }).model);
    expect(run()).toBe(run());
  });

  test("trying a different layout keeps the scale selected for a piece target", () => {
    const run = (seed: number) => generate(house, { ...default_parameters, target_pieces: 150, seed });
    const first = run(1);
    const alternative = run(3);
    expect(alternative.size_mm).toEqual(first.size_mm);
    expect(alternative.model.pieces).not.toEqual(first.model.pieces);
    expect(check_build(alternative)).toEqual([]);
  });
});
