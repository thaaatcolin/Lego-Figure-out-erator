import { name_bodies } from "./step_text";
import type { StepMesh, StepNode } from "./step_text";
import type { RasterImage, SceneGeometry } from "../core/types";

const max_triangles = 3_000_000;

/** Collects triangles from any source. */
export class SceneCollector {
  private readonly positions: number[] = [];
  private readonly colours: number[] = [];
  private readonly uvs: number[] = [];
  private readonly texture_indices: number[] = [];
  private readonly textures: RasterImage[] = [];
  private has_colour = false;
  private readonly body_names: string[] = [];
  private readonly body_ids: number[] = [];
  private readonly face_ids: number[] = [];

  /** The next triangles belong to a new body. */
  start_body(name: string): void {
    this.body_names.push(name);
  }

  add_texture(texture: RasterImage): number {
    this.has_colour = true;
    return this.textures.push(texture) - 1;
  }

  mark_coloured(): void {
    this.has_colour = true;
  }

  add_corner(x: number, y: number, z: number, red: number, green: number, blue: number, u = 0, v = 0): void {
    this.positions.push(x, y, z);
    this.colours.push(red, green, blue);
    this.uvs.push(u, v);
  }

  /** `face` is the number of the CAD face, for files that have faces. */
  close_triangle(texture: number, face?: number): void {
    if (face !== undefined) this.face_ids.push(face);
    this.texture_indices.push(texture);
    this.body_ids.push(Math.max(0, this.body_names.length - 1));
    if (this.texture_indices.length > max_triangles) throw new Error("The file has more than 3 million triangles. Simplify it first.");
  }

  build(): SceneGeometry {
    if (this.texture_indices.length === 0) throw new Error("The file contains no surfaces.");
    if (this.positions.some((value) => !Number.isFinite(value))) throw new Error("The file contains invalid coordinates.");
    return {
      positions: Float32Array.from(this.positions),
      colours: Uint8Array.from(this.colours),
      uvs: this.textures.length > 0 ? Float32Array.from(this.uvs) : new Float32Array(0),
      texture_indices: Int16Array.from(this.texture_indices),
      textures: this.textures,
      has_colour: this.has_colour,
      ...(this.body_names.length > 1 ? { body_ids: Uint16Array.from(this.body_ids), body_names: this.body_names } : {}),
      ...(this.face_ids.length > 0 ? { face_ids: Uint32Array.from(this.face_ids) } : {}),
    };
  }
}

/** The colours of the meshes are sRGB, 0..1. */
export function from_step_meshes(meshes: StepMesh[], root: StepNode = { name: "", meshes: [], children: [] }, colour_names: Record<string, string> = {}): SceneGeometry {
  const collector = new SceneCollector();
  const names = name_bodies(meshes, root);
  const solids: SceneGeometry["body_solids"] = [];
  const bodies: string[] = [];
  let first_face = 0;
  for (const [number, mesh] of meshes.entries()) {
    if (mesh.index.array.length === 0) continue;
    collector.start_body(names[number]);
    bodies.push(names[number]);
    solids.push(mesh.solid);
    const faces = mesh.brep_faces ?? [];
    const ranges = new Int32Array(mesh.index.array.length / 3).fill(-1);
    for (const [id, face] of faces.entries()) {
      if (face.first < 0 || face.last < face.first || face.last >= ranges.length) continue;
      ranges.fill(id, face.first, face.last + 1);
      if (face.color) collector.mark_coloured();
    }
    if (mesh.color) collector.mark_coloured();
    const { array } = mesh.attributes.position;
    for (let index = 0; index < mesh.index.array.length; index += 3) {
      const face = ranges[index / 3];
      const [red, green, blue] = (faces[face]?.color ?? mesh.color ?? [0.63, 0.65, 0.66]).map((value) => Math.round(value * 255));
      for (let corner = 0; corner < 3; corner++) {
        const vertex = 3 * mesh.index.array[index + corner];
        collector.add_corner(array[vertex], array[vertex + 1], array[vertex + 2], red, green, blue);
      }
      // Topological faces can share vertices. Only OCCT's triangle ranges define the face.
      collector.close_triangle(-1, first_face + (face >= 0 ? face : faces.length + index / 3));
    }
    first_face += faces.length + ranges.length;
  }
  const scene = collector.build();
  if (!meshes.some((mesh) => mesh.brep_faces?.length)) delete scene.face_ids;
  return { ...scene, colour_names, body_names: bodies, body_solids: solids, body_ids: scene.body_ids ?? new Uint16Array(scene.positions.length / 9) };
}
