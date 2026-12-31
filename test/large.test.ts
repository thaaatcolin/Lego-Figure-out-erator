import { describe, expect, test } from "vitest";
import { find_components, list_components, without_components } from "../src/core/components";
import { PieceGroups, reduce_pieces, repair_connections } from "../src/core/connect";
import { default_parameters, generate, largest_moving_mm } from "../src/core/generate";
import { Layout } from "../src/core/layout";
import { make_random } from "../src/core/random";
import { sample_duck, sample_house } from "../src/core/samples";
import { empty_cell, envelope_mm } from "../src/core/types";
import type { DesignParameters, SceneGeometry } from "../src/core/types";
import { scene_bounds } from "../src/core/voxelize";
import { make_build_order, make_pages, shown_pieces } from "../src/ui/book";
import { arm_joints, arm_scene } from "./box_machines";
import { check_build } from "./check_build";

const build = (scene: SceneGeometry, parameters: Partial<DesignParameters> = {}) => generate({ type: "scene", scene }, { ...default_parameters, ...parameters });

function make_layout(seed: number): Layout {
  const random = make_random(seed);
  const [nx, ny, nz] = [16, 12, 12];
  // Random holes give many loose groups.
  const cells = Int16Array.from({ length: nx * ny * nz }, () => (random() < 0.3 ? empty_cell : random() < 0.5 ? 1 : 4));
  const layout = new Layout(
    { nx, ny, nz, cells, coverage: new Uint8Array(cells.length).fill(255) },
    { style: "bricks_and_plates", use_slopes: false, use_tiles: false, use_side_studs: false, common_only: false, filler_colour: 1, band_origin: 0, base_plates: 0 },
  );
  layout.fill_all(random);
  return layout;
}

describe("groups of pieces", () => {
  test.each([1, 2, 3, 4, 5, 6])("local updates give the same groups as a full search, seed %i", (seed) => {
    const layout = make_layout(seed);
    const random = make_random(seed + 100);
    const groups = new PieceGroups(layout);
    for (let round = 0; round < 60; round++) {
      const present = layout.pieces.flatMap((piece, id) => (piece ? [id] : []));
      const targets = new Set(Array.from({ length: 1 + Math.floor(random() * 4) }, () => present[Math.floor(random() * present.length)]));
      const touched = new Set<number>();
      for (const id of targets) layout.for_each_joined(id, (other) => { if (!targets.has(other)) touched.add(other); });
      const removed = [...targets].map((id) => layout.remove(id));
      // Put only some of the space back, so that groups split and join.
      const [first] = removed;
      const added = random() < 0.5 ? [] : layout.fill([first.x, first.y, first.z], [first.x + first.size_x - 1, first.y + first.size_y - 1, first.z + first.size_z - 1], random, { noise: 4 });
      groups.compare([...targets], touched, added)!.commit();
      const fresh = new PieceGroups(layout);
      expect(groups.count).toBe(fresh.count);
      const pairs = new Set(layout.pieces.flatMap((piece, id) => (piece ? [`${groups.group_of(id)}/${fresh.group_of(id)}`] : [])));
      expect(pairs.size).toBe(fresh.count);
      expect(groups.piece_count).toBe(fresh.piece_count);
    }
  });

  test.each([1, 2, 3])("repair reports the real result, seed %i", (seed) => {
    const layout = make_layout(seed);
    const { joined } = repair_connections(layout, make_random(seed), 300);
    expect(joined).toBe(new PieceGroups(layout).count === 1);
    const before = new PieceGroups(layout).count;
    reduce_pieces(layout, make_random(seed), 200);
    expect(new PieceGroups(layout).count).toBeLessThanOrEqual(before);
  });
});

describe("build envelope", () => {
  test("a build of 1 metre is one body and follows the building rules", () => {
    const result = build(sample_duck(), { sizing: "size", max_width_mm: 1000, max_depth_mm: 1000, max_height_mm: 1000 });
    expect(result.stability.connected).toBe(true);
    expect(Math.max(...result.size_mm)).toBeLessThanOrEqual(1000);
    expect(Math.max(...result.size_mm)).toBeGreaterThan(950);
    expect(check_build(result)).toEqual([]);
  });

  test("no dimension goes past 96 inches when a lock scales the others", () => {
    // A flat bar: 96 inches wide would need a depth of 192 inches.
    const bar = sample_house();
    const positions = Float32Array.from(bar.positions, (value, index) => value * [0.1, 1, 0.02][index % 3]);
    const result = build({ ...bar, positions }, { sizing: "pieces", lock_width: true, max_width_mm: 800, keep_proportions: true });
    expect(Math.max(...result.size_mm)).toBeLessThanOrEqual(envelope_mm);
    expect(result.notes.join()).toContain("96 inches");
  });

  test("a machine above the joint limit is rigid and says so", () => {
    const limit = largest_moving_mm * 1.2;
    const result = build(arm_scene, { sizing: "size", max_width_mm: limit, max_depth_mm: limit, max_height_mm: limit, joints: arm_joints });
    expect(result.model.joints).toHaveLength(0);
    expect(result.stability.connected).toBe(true);
    expect(result.notes.join()).toContain("24 inches");
  });
});

describe("components", () => {
  const duck = find_components({ ...sample_duck(), body_ids: undefined, body_names: undefined });

  test("a mesh without names is divided into its closed bodies", () => {
    expect(duck.body_names).toHaveLength(6);
    const listed = list_components(duck);
    expect(listed.reduce((sum, { triangles }) => sum + triangles, 0)).toBe(duck.positions.length / 9);
    expect(listed.every(({ size }) => size.every((length) => length > 0))).toBe(true);
  });

  test("a removed component is not in the build", () => {
    const rest = without_components(find_components(arm_scene), new Set([2]));
    expect(new Set(rest.body_ids)).toEqual(new Set([0, 1]));
    expect(scene_bounds(rest).size[2]).toBeLessThan(0.8 * scene_bounds(arm_scene).size[2]);
    const result = build(rest, { sizing: "size", max_width_mm: 600, max_depth_mm: 600, max_height_mm: 200, joints: arm_joints });
    expect(result.model.joints.map(({ name }) => name)).toEqual(["Base"]);
    expect(check_build(result)).toEqual([]);
  });

  test("at least one component must stay", () => {
    expect(() => without_components(duck, new Set([0, 1, 2, 3, 4, 5]))).toThrow("at least one");
  });
});

test("the build order adds every piece once, and each page adds its own pieces", () => {
  const result = build(arm_scene, { sizing: "size", max_width_mm: 600, max_depth_mm: 600, max_height_mm: 200, joints: arm_joints });
  const pages = make_pages(result);
  const { pieces, counts } = make_build_order(pages);
  expect([...pieces].sort((first, second) => first - second)).toEqual(result.model.pieces.map((_, id) => id));
  expect(counts.at(-1)).toBe(pieces.length);
  pages.forEach((page, index) => {
    const placed = new Set(pieces.slice(0, counts[index]));
    expect(page.added.every((id) => placed.has(id))).toBe(true);
    expect(shown_pieces(page).every((id) => placed.has(id))).toBe(true);
  });
});
