import { Color, SRGBColorSpace, TextureLoader, Vector3 } from "three";
import type { BufferGeometry, Material, Mesh, MeshStandardMaterial, Object3D } from "three";
import { import_step, name_bodies } from "./step_text";
import type { StepMesh, StepNode } from "./step_text";
import type { Axis, JointDefinition, RasterImage, SceneGeometry } from "../core/types";

export const model_extensions = ["stl", "obj", "glb", "gltf", "step", "stp"];
export const image_extensions = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
const max_triangles = 3_000_000;
const texture_limit = 1024;

export type UpAxis = "x" | "y" | "z" | "-x" | "-y" | "-z";

export interface LoadedModel {
  /** Coordinates exactly as in the file. */
  scene: SceneGeometry;
  /** The usual up axis for this file format. */
  up: UpAxis;
}

export function extension_of(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1).toLowerCase();
}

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

export async function load_model(name: string, content: ArrayBuffer): Promise<LoadedModel> {
  switch (extension_of(name)) {
    case "stl": {
      const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
      return { scene: from_geometry(new STLLoader().parse(content)), up: "z" };
    }
    case "obj": {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      return { scene: from_object(new OBJLoader().parse(new TextDecoder().decode(content)), false), up: "y" };
    }
    case "glb":
    case "gltf": {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const loader = new GLTFLoader();
      // Image elements work under a strict content policy. The default loader uses fetch, which does not.
      loader.register((parser) => {
        (parser as unknown as { textureLoader: TextureLoader }).textureLoader = new TextureLoader();
        return { name: "image_element_textures" };
      });
      try {
        return { scene: from_object((await loader.parseAsync(content, "")).scene, true), up: "y" };
      } catch (error) {
        const message = String(error);
        if (/draco|meshopt|ktx2/i.test(message)) throw new Error("This GLB file is compressed. Export it again without Draco, Meshopt or KTX2 compression.");
        throw error;
      }
    }
    case "step":
    case "stp":
      return { scene: await load_step(content), up: "z" };
    default:
      throw new Error("This file type is not supported. Use STL, OBJ, GLB, STEP, PNG, JPG or WebP.");
  }
}

async function load_step(content: ArrayBuffer): Promise<SceneGeometry> {
  const [{ default: start_occt }, { default: wasm_url }] = await Promise.all([import("occt-import-js"), import("occt-import-js/dist/occt-import-js.wasm?url")]);
  const occt = await start_occt({ locateFile: () => wasm_url });
  const { meshes, root, colour_names } = import_step(occt, new Uint8Array(content), { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.5 });
  return from_step_meshes(meshes, root, colour_names);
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

function from_geometry(geometry: BufferGeometry): SceneGeometry {
  const collector = new SceneCollector();
  const position = geometry.getAttribute("position");
  const rgb = geometry.getAttribute("color");
  const colour = new Color();
  if (rgb) collector.mark_coloured();
  const groups = geometry.groups.filter(({ count }) => count > 0);
  let group = 0;
  for (let index = 0; index + 2 < position.count; index += 3) {
    if (groups.length > 1 && index === groups[group]?.start) collector.start_body(`Solid ${++group}`);
    for (let at = index; at < index + 3; at++) {
      const hex = rgb ? colour.setRGB(rgb.getX(at), rgb.getY(at), rgb.getZ(at)).getHex(SRGBColorSpace) : 0xa0a5a9;
      collector.add_corner(position.getX(at), position.getY(at), position.getZ(at), hex >> 16, (hex >> 8) & 255, hex & 255);
    }
    collector.close_triangle(-1);
  }
  return collector.build();
}

function from_object(root: Object3D, gltf: boolean): SceneGeometry {
  const collector = new SceneCollector();
  const texture_ids = new Map<unknown, number>();
  root.updateMatrixWorld(true);
  const point = new Vector3();
  const colour = new Color();
  root.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    const { geometry } = mesh;
    collector.start_body(mesh.name || mesh.parent?.name || "Body");
    const position = geometry.getAttribute("position");
    const uv = geometry.getAttribute("uv");
    const vertex_colour = geometry.getAttribute("color");
    const index = geometry.getIndex();
    const count = index ? index.count : position.count;
    const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as Material[];
    const groups = geometry.groups.length > 0 && materials.length > 1 ? geometry.groups : [{ start: 0, count, materialIndex: 0 }];
    // A mirrored transform turns triangles inside out. Reverse them to keep the outside outside.
    const is_mirrored = mesh.matrixWorld.determinant() < 0;
    if (vertex_colour) collector.mark_coloured();
    for (const group of groups) {
      const material = materials[group.materialIndex ?? 0] as MeshStandardMaterial;
      let texture = -1;
      if (material?.map?.image && uv) {
        if (!texture_ids.has(material.map)) texture_ids.set(material.map, collector.add_texture(rasterize(material.map.image as CanvasImageSource & { width: number; height: number }, texture_limit)));
        texture = texture_ids.get(material.map)!;
      }
      const base = material?.color ?? new Color(1, 1, 1);
      // A plain white material is the default of files without colour.
      if (gltf || base.getHex(SRGBColorSpace) !== 0xffffff) collector.mark_coloured();
      const end = Math.min(count, group.start + group.count);
      for (let start = group.start; start + 2 < end; start += 3) {
        for (const corner of is_mirrored ? [0, 2, 1] : [0, 1, 2]) {
          const vertex = index ? index.getX(start + corner) : start + corner;
          mesh.getVertexPosition(vertex, point).applyMatrix4(mesh.matrixWorld);
          colour.copy(base);
          if (vertex_colour) colour.multiply(new Color(vertex_colour.getX(vertex), vertex_colour.getY(vertex), vertex_colour.getZ(vertex)));
          const hex = colour.getHex(SRGBColorSpace);
          collector.add_corner(point.x, point.y, point.z, hex >> 16, (hex >> 8) & 255, hex & 255, uv ? uv.getX(vertex) : 0, uv ? uv.getY(vertex) : 0);
        }
        collector.close_triangle(texture);
      }
    }
  });
  return collector.build();
}

function rasterize(image: CanvasImageSource & { width: number; height: number }, limit: number): RasterImage {
  const scale = Math.min(1, limit / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0, width, height);
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

/** Decode a picture. The browser applies its rotation and converts its colours to sRGB. */
export async function load_image(file: Blob): Promise<RasterImage> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return rasterize(image, texture_limit);
  } catch {
    throw new Error("The browser cannot read this picture. Use PNG, JPG or WebP.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Each row gives the source axis and sign for the new x, y and z. All of them are pure rotations. */
const axis_rows: Record<UpAxis, [number, number][]> = {
  z: [[0, 1], [1, 1], [2, 1]],
  "-z": [[0, 1], [1, -1], [2, -1]],
  y: [[0, 1], [2, -1], [1, 1]],
  "-y": [[0, 1], [2, 1], [1, -1]],
  x: [[1, 1], [2, 1], [0, 1]],
  "-x": [[1, 1], [2, -1], [0, -1]],
};

/** Rotate a scene so that `up` points to +Z. `turns` adds quarter turns about the vertical axis. */
export function orient_scene(scene: SceneGeometry, up: UpAxis, turns: number): SceneGeometry {
  const positions = new Float32Array(scene.positions.length);
  for (let index = 0; index < positions.length; index += 3) {
    let [x, y, z] = axis_rows[up].map(([axis, sign]) => sign * scene.positions[index + axis]);
    for (let turn = 0; turn < turns; turn++) [x, y] = [-y, x];
    positions[index] = x;
    positions[index + 1] = y;
    positions[index + 2] = z;
  }
  return { ...scene, positions };
}

/** Turn joints from file coordinates in the same way as `orient_scene`. */
export function orient_joints(joints: JointDefinition[], up: UpAxis, turns: number): JointDefinition[] {
  const names: Axis[] = ["x", "y", "z"];
  return joints.map((joint) => {
    const axes = axis_rows[up].map(([axis]) => names[axis]);
    let [x, y, z] = axis_rows[up].map(([axis, sign]) => {
      const value = joint.centre?.[names[axis]];
      return value === undefined ? undefined : sign * value;
    });
    for (let turn = 0; turn < turns; turn++) {
      [x, y] = [y === undefined ? undefined : -y, x];
      [axes[0], axes[1]] = [axes[1], axes[0]];
    }
    return { ...joint, axis: names[axes.indexOf(joint.axis)], centre: { x, y, z } };
  });
}
