import { describe, expect, test } from "vitest";
import { colours, is_available, parts } from "../src/core/catalog";
import { default_parameters, generate } from "../src/core/generate";
import { CollisionTest } from "../src/core/joint_test";
import { active_joints } from "../src/core/rigs";
import { plate_height_mm, stud_pitch_mm } from "../src/core/types";
import type { DesignParameters, GenerationResult, JointDefinition, RasterImage, SceneGeometry } from "../src/core/types";
import { arm_joints, arm_scene, boxes_scene } from "./box_machines";
import { check_build } from "./check_build";

const block = boxes_scene([[0, 0, 0, 100, 60, 80]]);
const build = (scene: SceneGeometry, changes: Partial<DesignParameters>): GenerationResult => generate({ type: "scene", scene }, { ...default_parameters, ...changes });
const locks = { width: "lock_width", depth: "lock_depth", height: "lock_height" } as const;

describe("locked dimensions", () => {
  const cases: [string, Partial<DesignParameters>, (number | undefined)[]][] = [
    ["width", { max_width_mm: 160 }, [160, undefined, undefined]],
    ["depth", { max_depth_mm: 80 }, [undefined, 80, undefined]],
    ["height", { max_height_mm: 96 }, [undefined, undefined, 96]],
    ["width,depth", { max_width_mm: 80, max_depth_mm: 128 }, [80, 128, undefined]],
    ["width,depth,height", { max_width_mm: 120, max_depth_mm: 64, max_height_mm: 48 }, [120, 64, 48]],
  ];
  for (const [names, sizes, wanted] of cases) {
    for (const extra of [{}, { base_plate: "always" as const }, { use_tiles: true }, { keep_proportions: false, target_pieces: 200 }]) {
      test(`${names} ${JSON.stringify(extra)}`, () => {
        const flags = Object.fromEntries(names.split(",").map((name) => [locks[name as keyof typeof locks], true]));
        const result = build(block, { ...sizes, ...flags, ...extra });
        wanted.forEach((size, axis) => size !== undefined && expect(result.size_mm[axis]).toBeCloseTo(size, 3));
        expect(check_build(result)).toEqual([]);
      });
    }
  }

  test("free dimensions follow the piece target", () => {
    const common = { lock_height: true, max_height_mm: 64, keep_proportions: false };
    const small = build(block, { ...common, target_pieces: 60 });
    const large = build(block, { ...common, target_pieces: 300 });
    expect(small.size_mm[2]).toBeCloseTo(64);
    expect(large.size_mm[2]).toBeCloseTo(64);
    expect(large.size_mm[0]).toBeGreaterThan(small.size_mm[0]);
  });

  test("a mosaic keeps a locked width", () => {
    const image: RasterImage = { width: 40, height: 30, data: Uint8ClampedArray.from({ length: 4800 }, (_, index) => (index % 4 === 3 ? 255 : (index * 7) % 256)) } as RasterImage;
    const result = generate({ type: "image", image }, { ...default_parameters, lock_width: true, max_width_mm: 192, target_pieces: 100 });
    expect(result.size_mm[0]).toBeCloseTo(192);
    expect(check_build(result)).toEqual([]);
  });
});

describe("colour swaps", () => {
  const first = build(block, { target_pieces: 150 });
  test("the parts list follows the swap", () => {
    const { source, pieces } = first.palette[0];
    const target = colours.findIndex(({ name }) => name === "Yellow");
    const swapped = build(block, { target_pieces: 150, colour_swaps: [[source, target]] });
    expect(first.bom.some(({ colour }) => colour === source)).toBe(true);
    expect(swapped.bom.some(({ colour }) => colour === source)).toBe(false);
    expect(swapped.palette.find((entry) => entry.source === source)?.colour).toBe(target);
    expect(pieces).toBeGreaterThan(0);
    expect(check_build(swapped)).toEqual([]);
  });

  test("a rare colour uses only pieces that exist", () => {
    for (let target = 0; target < colours.length; target++) {
      const result = build(block, { sizing: "size", max_width_mm: 48, colour_swaps: [[first.palette[0].source, target]] });
      expect(result.model.pieces.every(({ part, colour }) => is_available(part, colour))).toBe(true);
    }
  });
});

const joint = (kind: JointDefinition["kind"], axis: JointDefinition["axis"], centre?: JointDefinition["centre"]): JointDefinition => ({ name: "Test joint", kind, axis, parent: -1, bodies: [1], centre });

/** Each joint moves, and all positions inside its travel are free. */
function expect_motion(result: GenerationResult, count: number): void {
  expect(check_build(result)).toEqual([]);
  expect(result.model.joints.length).toBe(count);
  const collisions = new CollisionTest(result.model);
  result.model.joints.forEach(({ low, high, step }, index) => {
    expect(high - low).toBeGreaterThanOrEqual(step);
    for (let value = low; value <= high + 1e-6; value += step) expect(collisions.hits(result.model.joints.map((_, other) => (other === index ? value : 0)))).toBe(false);
  });
}

describe("joints", () => {
  const cases: [string, number[][], JointDefinition][] = [
    ["turntable", [[0, 0, 0, 80, 80, 30], [10, 10, 30, 60, 60, 40]], joint("turntable", "z")],
    ["hinge x", [[0, 0, 0, 40, 100, 90], [40, 30, 50, 30, 30, 90]], joint("hinge", "x", { y: 45, z: 65 })],
    ["hinge y", [[0, 0, 0, 100, 40, 90], [30, 40, 50, 30, 30, 90]], joint("hinge", "y", { x: 45, z: 65 })],
    ["slide x", [[0, 0, 0, 160, 70, 30], [50, 10, 30, 60, 50, 30]], joint("slide", "x")],
    ["slide y", [[0, 0, 0, 70, 160, 30], [10, 50, 30, 50, 60, 30]], joint("slide", "y")],
    ["lift", [[0, 40, 0, 80, 40, 200], [16, 0, 90, 48, 40, 90]], joint("lift", "z")],
  ];
  for (const [name, boxes, definition] of cases) {
    test(name, () => {
      const height = Math.max(...boxes.map((box) => box[2] + box[5]));
      expect_motion(build(boxes_scene(boxes), { sizing: "size", max_width_mm: 900, max_depth_mm: 900, max_height_mm: height * 1.1, joints: [definition] }), 1);
    });
  }
});

describe("a machine with two joints", () => {
  const machine = (height: number, changes: Partial<DesignParameters> = {}) =>
    build(arm_scene, { sizing: "size", max_width_mm: 900, max_depth_mm: 900, max_height_mm: height, joints: arm_joints, ...changes });
  test.each([190, 240])("both axes move at %i mm", (height) => expect_motion(machine(height), 2));
  test("a size limit includes the base", () => expect(machine(170).size_mm[2]).toBeLessThanOrEqual(170));
  test("a locked height stays exact with joints", () => {
    const result = machine(208, { lock_height: true });
    expect(Math.abs(result.size_mm[2] - Math.round(208 / plate_height_mm) * plate_height_mm)).toBeLessThan(0.01);
    expect_motion(result, 2);
  });
});

test("a joint that is off gives its bodies to its carrier", () => {
  const choice = (parent: number, bodies: number[], is_on: boolean) => ({ ...joint("hinge", "x"), parent, bodies, is_on });
  const active = active_joints([choice(-1, [1], true), choice(0, [2], false), choice(1, [3], true)]);
  expect(active.map(({ parent, bodies }) => [parent, bodies])).toEqual([[-1, [1, 2]], [0, [3]]]);
});

test("joint parts keep their sizes", () => {
  for (const kind of ["pin_brick", "holed_plate", "round_brick", "turntable_base", "turntable_top"]) expect(parts.some((part) => part.kind === kind)).toBe(true);
  expect(stud_pitch_mm).toBe(8);
});
