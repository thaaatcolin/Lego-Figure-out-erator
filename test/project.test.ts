import { describe, expect, it } from "vitest";
import { find_components } from "../src/core/components";
import { default_parameters, generate } from "../src/core/generate";
import { sample_duck, sample_heart } from "../src/core/samples";
import { colours, is_available } from "../src/core/catalog";
import { piece_key, replay_edits } from "../src/core/recolour";
import { decode_project, encode_project } from "../src/input/project";
import type { Project } from "../src/input/project";

function sample(): Project {
  const scene = find_components(sample_duck(), "bodies");
  const n = scene.positions.length / 9;
  scene.paint = new Int16Array(n).fill(-1);
  scene.paint[3] = 4;
  scene.detail = new Uint8Array(n);
  scene.detail[2] = 3;
  scene.face_ids = Uint32Array.from({ length: n }, (_, i) => 600000 + (i >> 1));
  scene.body_solids = scene.body_names!.map((_, i) => i ? true : undefined);
  return {
    file: { type: "scene", name: "Example duck", scene, turns: 3, up: "-y", removed: new Set([1]),
      joints: [{ name: "Head", is_on: true, axis: "x", bodies: [1], parent: -1, kind: "hinge" }] },
    parameters: { ...default_parameters, target_pieces: 700, colour_swaps: [[3, 4]] },
    view: "model", page: 4, built: true, unit: "mm", example_colours: false,
    selection: { mode: "faces", match: "shape", angle: 20, scope: true, tolerance: 3, seeds: [1], components: [], materials: [], faces: new Uint32Array([1,2]) },
    organisation: { names: scene.body_names!.map((s, i) => i ? s : "My duck"), groups: [{ name: "Body", members: [0, 1] }] },
    edits: { selected: [], painted: [] },
  };
}

const read = (p: Project) => decode_project(encode_project(p).buffer as ArrayBuffer);

describe("Local projects", () => {
  it("round-trips the complete editable source, including typed buffers and selections", () => {
    const p = sample();
    const back = read(p);
    expect(back).toEqual(p);
    if (back.file.type !== "scene") throw Error();
    expect(back.file.scene.body_ids).toBe(back.file.scene.part_ids);
    expect(back.file.scene.body_names).toBe(back.file.scene.part_names);
  });
  it("retains original RGBA pixels in an image-only project", () => {
    const p = sample();
    p.file = { type: "image", name: "A heart", image: sample_heart() };
    p.organisation = { names: [], groups: [] };
    p.selection.faces = new Uint32Array();
    p.selection.seeds = [];
    expect(read(p)).toEqual(p);
  });
  it("reapplies edited colors to matching part placements after reordering, updating the parts list", () => {
    const result = generate({ type: "scene", scene: sample_duck() }, { ...default_parameters, target_pieces: 80 });
    const before = result.model.pieces[0];
    const colour = colours.findIndex((_, i) => i !== before.colour && is_available(before.part, i));
    expect(colour).toBeGreaterThanOrEqual(0);
    const count = () => result.bom.find(b => b.part === before.part && b.colour === colour)?.quantity ?? 0;
    const original = count();
    const key = piece_key(before);
    const p = sample();
    p.edits = { selected: [key], painted: [[key,colour],["missing",colour]] };
    result.model.pieces.reverse();
    const last = result.model.pieces.length - 1;
    const applied = replay_edits(result, read(p).edits);
    expect(applied).toEqual({ selected: [last], painted: [[last, colour]], lost: 1 });
    expect(before.colour).toBe(colour);
    expect(count()).toBe(original + 1);
  });
  it("rejects truncated data, bad sizes, invalid indices, duplicate group membership and cyclic joints", () => {
    const file = encode_project(sample());
    expect(() => decode_project(file.slice(0,-1).buffer)).toThrow();
    file[4] = file[5] = file[6] = file[7] = 255;
    expect(() => decode_project(file.buffer as ArrayBuffer)).toThrow();
    const p = sample();
    if (p.file.type !== "scene") throw Error();
    p.file.joints[0].parent = 0;
    expect(() => read(p)).toThrow();
    p.file.joints = [];
    p.organisation.groups.push({ name: "Duplicate", members: [0] });
    expect(() => read(p)).toThrow();
    p.organisation.groups = [];
    p.file.scene.paint![0] = 3000;
    expect(() => read(p)).toThrow();
  });
});
