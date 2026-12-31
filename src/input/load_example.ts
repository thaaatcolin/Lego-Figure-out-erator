import { unzlibSync } from "fflate";
import type { SceneGeometry } from "../core/types";
import { from_step_meshes } from "./load_model";
import { linear_to_srgb } from "./step_text";
import type { StepNode } from "./step_text";

interface ExampleHeader {
  /** Millimetres per position unit. */
  step: number;
  palette: ([number, number, number] | null)[];
  /** Older files have linear colours and no names. */
  colour_names?: Record<string, string>;
  bodies: { name: string; vertices: number; triangles: number }[];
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
  let [vertex, triangle] = [0, 0];
  const meshes = bodies.map((body) => {
    const mesh = {
      name: body.name,
      attributes: { position: { array: Array.from(positions.subarray(3 * vertex, 3 * (vertex + body.vertices)), (value) => value * step) } },
      index: { array: Array.from(indices.subarray(3 * triangle, 3 * (triangle + body.triangles))) },
      brep_faces: Array.from(colours.subarray(triangle, triangle + body.triangles), (colour, face) => ({
        first: face, last: face, color: palette[colour],
      })),
    };
    vertex += body.vertices;
    triangle += body.triangles;
    return mesh;
  });
  return from_step_meshes(meshes, root, colour_names);
}
