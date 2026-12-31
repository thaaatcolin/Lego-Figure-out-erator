import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { find_components } from "../src/core/components";
import { default_parameters, generate, isolate_section } from "../src/core/generate";
import { build_joints } from "../src/core/stability";
import { example_settings, read_example, set_base_colours } from "../src/input/load_example";
import { colours, parts } from "../src/core/catalog";
import { orient_scene } from "../src/input/load_model";
import { check_build } from "./check_build";

test.each([["cybertruck", 500, "z"], ["airstream", 500, "y"], ["waverunner", 500, "y"], ["cooler", 500, "z"], ["box", 1000, "y"], ["cobot", 500, "y"]] as const)("the %s example is connected and follows the building rules", (name, target_pieces, up) => {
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
  expect(result.notes.join(" ")).not.toContain("could not be attached");
  const { pieces, nx, ny, nz } = result.model;
  const color = (name: string) => colours.findIndex((item) => item.name === name);
  const count = (name: string) => pieces.filter((piece) => piece.colour === color(name)).length;
  if (name === "box" || name === "cooler") {
    const edge = Math.min(...pieces.filter(p=>p.section==="lid").map(p=>p.z));
    expect(edge).toBeGreaterThan(nz/2);
    expect(edge).toBeLessThan(nz);
    expect(pieces.every(p=>p.section==="lid" ? p.z>=edge : p.z+p.size_z<=edge)).toBe(true);
    const contacts = build_joints(result.model).flatMap((list,i) => pieces[i].section ? [] : list.filter(j=>pieces[j.other].section));
    expect(contacts.map(j=>j.studs)).toEqual([1,1,1,1]);
    // These two examples have a continuous floor. Check the full width of each
    // occupied row so an off-center hole cannot escape a central-area test.
    for (let y = 0; y < ny; y++) {
      const floor = new Uint8Array(nx);
      for (const p of pieces) if (p.z < nz*0.15 && y >= p.y && y < p.y+p.size_y) floor.fill(1, p.x, p.x+p.size_x);
      if (floor.includes(1)) expect(floor.slice(floor.indexOf(1),floor.lastIndexOf(1)+1).includes(0)).toBe(false);
    }
    const halves = (["tub","lid"] as const).map(side=>isolate_section(result,side,default_parameters));
    expect(halves[0].model.pieces.length + halves[1].model.pieces.length).toBe(pieces.length);
    for (const half of halves) {
      expect(half.stability.connected).toBe(true);
      expect(check_build(half)).toEqual([]);
    }
  }
  if (name === "airstream" || name === "cybertruck") {
    for (const kind of ["tyre","wheel","wheel_axle","pin_brick"]) expect(pieces.filter(p=>parts[p.part].kind===kind)).toHaveLength(4);
    expect(pieces.some(p=>parts[p.part].kind==="bow")).toBe(true);
  }
  if (name === "box") {
    expect(pieces.filter((p) => p.z + p.size_z === nz).every((p) => p.colour === color("Yellow"))).toBe(true);
    expect(count("Black")).toBeGreaterThan(100);
    for (let y=Math.ceil(ny*0.2);y<ny*0.8;y++) for (let x=Math.ceil(nx*0.2);x<nx*0.8;x++) {
      expect(pieces.some(p=>p.z<nz/10 && p.x<=x && p.x+p.size_x>x && p.y<=y && p.y+p.size_y>y)).toBe(true);
    }
  } else if (name === "cybertruck") {
    // Wheels at both ends on both sides, and smoked glass above the beltline.
    for (const x of [0.12, 0.88]) for (const y of [0.2, 0.8]) {
      expect(pieces.some((p) => parts[p.part].kind==="tyre" && p.z < nz * 0.25 && Math.abs(p.x / nx - x) < 0.14 && Math.abs(p.y / ny - y) < 0.12)).toBe(true);
    }
    expect(pieces.filter((p) => p.z > nz * 0.65 && p.colour === color("Trans-Black")).length).toBeGreaterThan(10);
    expect(pieces.some(p=>parts[p.part].kind==="windscreen")).toBe(true);
    // Read the outermost pieces in each row of the final build, after the connection and stock passes.
    const sides = [0,0];
    let headlights = 0, brake_lights = 0;
    for (let z = Math.floor(nz / 2); z < nz; z++) {
      const row = pieces.filter(p => p.z <= z && z < p.z+p.size_z && p.wheel_set === undefined);
      const visible = (axis: "x" | "y", back: boolean) => {
        const along = axis === "x" ? "y" : "x";
        const span = along === "y" ? "size_y" : "size_x";
        row.sort((a,b) => (a[axis]-b[axis]) * (back ? -1 : 1));
        return Array.from({length:axis === "x" ? ny : nx}, (_, i) => {
          const c = row.find(p => p[along]<=i && p[along]+p[span]>i)?.colour;
          return c === color("Trans-Black") ? "g" : c === color("Black") ? "b"
            : c === color("White") ? "w" : c === color("Red") ? "r" : ".";
        }).join("");
      };
      for (const side of [0,1]) if (/gggb+ggg/.test(visible("x", !!side))) sides[side]++;
      for (const band of visible("y", false).match(/w+/g) ?? []) headlights = Math.max(headlights, band.length);
      for (const band of visible("y", true).match(/r+/g) ?? []) brake_lights = Math.max(brake_lights, band.length);
    }
    expect(Math.min(...sides)).toBeGreaterThanOrEqual(3);
    expect(Math.min(headlights, brake_lights)).toBeGreaterThan(0.65 * nx);
  } else if (name === "airstream") {
    expect(count("Trans-Black")).toBeGreaterThan(50);
    expect(count("Trans-Clear")).toBeGreaterThan(0);
    expect(pieces.filter(p=>parts[p.part].rebrickable==="55976")).toHaveLength(4);
    expect(result.stability.weak_joints).toEqual([]);
    expect(result.notes.some((note) => note.includes("resolved"))).toBe(true);
    const repaired = result.repaired_pieces ?? [];
    expect(repaired.length).toBeGreaterThan(0);
    expect(repaired.every((id) => ["brick","plate"].includes(parts[pieces[id].part].kind))).toBe(true);
    expect(pieces.some((p) => p.z > nz * 0.9 && p.colour === color("White"))).toBe(true);
    expect(count("Black")).toBeGreaterThan(20);
  } else if (name === "waverunner") {
    expect(scene.body_solids).toEqual(Array(22).fill(true));
    expect(count("Lavender")).toBeGreaterThan(100);
    expect(pieces.some(p=>parts[p.part].kind==="bow")).toBe(true);
  } else if (name==="cobot") {
    expect(scene.body_solids).toEqual(Array(9).fill(true));
    expect(count("White")).toBeGreaterThan(100);
    expect(count("Bright Green")).toBeGreaterThan(100);
  } else {
    expect(scene.body_solids).toEqual([true,true,true,false]);
    expect(count("White")).toBeGreaterThan(10);
    expect(count("Light Bluish Gray")).toBeGreaterThan(50);
  }
});
