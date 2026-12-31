import { unzlibSync } from "fflate";
import { colours } from "../core/catalog";
import { NumberGroups } from "../core/faces";
import type { SceneGeometry } from "../core/types";
import { from_step_meshes } from "./load_model";
import { linear_to_srgb } from "./step_text";
import type { StepNode } from "./step_text";

/** The optional suggested palettes apply only to two uncolored demo files. */
export const example_settings = {
  cybertruck: { name: "Cybertruck", up: "z", detail: 1800 },
  airstream: { name: "Airstream", up: "y", detail: 2720 },
  waverunner: { name: "Waverunner", up: "y", detail: 1200, suggested: ["Medium Azure", "Black", "White", "Black", "Black"] },
  cooler: { name: "Coleman cooler", up: "y", detail: 1000 },
  box: { name: "Greenmade 27G box", up: "y", detail: 1200, suggested: ["Black", "Yellow"] },
} as const;

/** Match the uncolored source preview to its base color, or use a demo palette per body. */
export function set_base_colours(scene: SceneGeometry, base: number, suggested: readonly string[] = []): void {
  const palette = suggested.map((name) => colours.find((colour) => colour.name === name)!.rgb);
  scene.has_colour = palette.length > 0;
  for (let at = 0; at < scene.colours.length; at += 9) {
    const rgb = palette[scene.body_ids?.[at / 9] ?? 0] ?? colours[base].rgb;
    for (let k = 0; k < 9; k++) scene.colours[at + k] = rgb[k % 3];
  }
}

interface ExampleHeader {
  /** Millimetres per position unit. */
  step: number;
  palette: ([number, number, number] | null)[];
  /** Older files have linear colours and no names. */
  colour_names?: Record<string, string>;
  bodies: { name: string; vertices: number; triangles: number; solid?: boolean; faces?: [number, number][] }[];
  root: StepNode;
}

/** Read a file from tools/make_example.mjs. */
export function read_example(content: Uint8Array): SceneGeometry {
  const { buffer } = Uint8Array.from(unzlibSync(content));
  const header_length = new Uint32Array(buffer, 0, 1)[0];
  const { step, palette: stored, bodies, root, colour_names } = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, header_length))) as ExampleHeader;
  const palette = stored.map((colour) => colour && (colour.map((value) => (colour_names ? value / 255 : linear_to_srgb(value / 255))) as [number, number, number]));
  const triangles = bodies.reduce((sum, body) => sum + body.triangles, 0);
  const vertices = bodies.reduce((sum, body) => sum + body.vertices, 0);
  const index_start = 4 + header_length;
  const colour_start = index_start + 12 * triangles;
  const indices = new Uint32Array(buffer, index_start, 3 * triangles);
  const colours = new Uint8Array(buffer, colour_start, triangles);
  const positions = new Int16Array(buffer, colour_start + triangles + (triangles % 2), 3 * vertices);
  const legacy_ids = new Uint32Array(triangles);
  const legacy = !bodies.some((body) => body.faces);
  let [vertex, triangle] = [0, 0];
  const meshes = bodies.map((body) => {
    const index = Array.from(indices.subarray(3 * triangle, 3 * (triangle + body.triangles)));
    if (legacy) {
      // The original example format saved colors per triangle, but omitted the CAD face table.
      const groups = new NumberGroups(body.vertices);
      index.forEach((point, at) => groups.join(point, index[at - at % 3]));
      for (let t = 0; t < body.triangles; t++) legacy_ids[triangle + t] = vertex + groups.find(index[3 * t]);
    }
    const mesh = {
      name: body.name,
      solid: body.solid,
      attributes: { position: { array: Array.from(positions.subarray(3 * vertex, 3 * (vertex + body.vertices)), (value) => value * step) } },
      index: { array: index },
      brep_faces: body.faces
        ? body.faces.map(([first, last]) => ({ first, last, color: palette[colours[triangle + first]] }))
        : Array.from(colours.subarray(triangle, triangle + body.triangles), (colour, face) => ({
            first: face, last: face, color: palette[colour],
          })),
    };
    vertex += body.vertices;
    triangle += body.triangles;
    return mesh;
  });
  const scene = from_step_meshes(meshes, root, colour_names);
  if (legacy) scene.face_ids = legacy_ids;
  // The packed STL examples have one unnamed mesh. Recover their separate bodies from the geometry.
  if (bodies.length === 1 && !bodies[0].name && !bodies[0].faces) {
    delete scene.face_ids;
    delete scene.body_ids;
    delete scene.body_names;
    delete scene.body_solids;
  }
  return scene;
}
