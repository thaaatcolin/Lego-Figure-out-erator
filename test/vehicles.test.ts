import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parts } from "../src/core/catalog";
import { default_parameters, generate } from "../src/core/generate";
import { wheel_sets } from "../src/core/wheel_parts";
import { read_example } from "../src/input/load_example";
import { orient_scene } from "../src/input/load_model";
import { check_build } from "./check_build";

const truck = read_example(readFileSync("src/examples/cybertruck.bin"));
const sizes = [["18977",176],["92402",216],["56898",304],["55976",360],["32019",408],["44771",456],["56907",488]] as const;
test.each(sizes)("tire %s at %i mm clears the chassis, matches its axle and sits on the ground", (preferred_tyre, length) => {
  const set = wheel_sets.find(s => parts[s.tyre].rebrickable===preferred_tyre)!;
  const turn = Number(length%16 !== 0);
  const scene = orient_scene(truck,"z",turn);
  const result = generate({ type:"scene",scene },{ ...default_parameters, sizing:"size", max_width_mm:length, max_depth_mm:length, preferred_tyre });
  const {pieces} = result.model;
  for(const part of [set.wheel,set.tyre,set.axle]) expect(pieces.filter(p=>p.part===part)).toHaveLength(4);
  expect(new Set(pieces.filter(p=>p.part===set.tyre).map(p=>p.facing))).toEqual(new Set([turn,turn+2]));
  expect(check_build(result)).toEqual([]);
  expect(result.stability.connected).toBe(true);
  expect(result.size_mm.every(n=>n<=length+1e-5)).toBe(true);
});

test("an impossible tire preference cannot force a collision or an incompatible part",()=>{
  const r=generate({type:"scene",scene:truck},{...default_parameters,preferred_tyre:"56907",target_pieces:500});
  const tires=r.model.pieces.filter(p=>parts[p.part].kind==="tyre");
  expect(tires).toHaveLength(4);
  expect(tires.every(p=>parts[p.part].rebrickable!=="56907")).toBe(true);
  expect(r.notes.join(" ")).toContain("preferred tire");
  expect(check_build(r)).toEqual([]);
});

test("wheel conversion and shaped parts can be turned off independently",()=>{
  const r=generate({type:"scene",scene:truck},{...default_parameters,use_wheels:false,use_special:false});
  expect(r.model.pieces.every(p=>p.wheel_set===undefined && ["brick","plate","slope","inverted_slope","cheese_slope"].includes(parts[p.part].kind))).toBe(true);
  expect(check_build(r)).toEqual([]);
});
