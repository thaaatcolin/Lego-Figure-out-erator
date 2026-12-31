import { Color, SRGBColorSpace, TextureLoader, Vector3 } from "three";
import type { BufferGeometry, Material, Mesh, MeshStandardMaterial, Object3D } from "three";
import { SceneCollector } from "./scene";
export { SceneCollector, from_step_meshes } from "./scene";
import type { Axis, JointDefinition, ProgressCallback, RasterImage, SceneGeometry } from "../core/types";

export const model_extensions = ["stl", "obj", "glb", "gltf", "step", "stp"];
export const image_extensions = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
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

export async function load_model(name: string, content: ArrayBuffer, signal?: AbortSignal, report?: ProgressCallback): Promise<LoadedModel> {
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
      return { scene: await load_step(content, signal, report), up: "z" };
    default:
      throw new Error("This file type is not supported. Use STL, OBJ, GLB, STEP, PNG, JPG or WebP.");
  }
}

function load_step(content: ArrayBuffer, signal?: AbortSignal, report?: ProgressCallback): Promise<SceneGeometry> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL("./step.worker.ts", import.meta.url), { type: "module" });
    const cancel = () => { worker.terminate(); reject(signal!.reason); };
    const finish = () => {
      signal?.removeEventListener("abort",cancel);
      worker.terminate();
    };
    signal?.addEventListener("abort",cancel,{ once:true });
    worker.onmessage = ({ data }) => {
      if (data.stage) { report?.(data.stage,data.fraction); return; }
      finish();
      if (data.error) reject(new Error(data.error));
      else resolve(data.scene);
    };
    worker.onerror = () => { finish(); reject(new Error("The STEP reader stopped. Try a smaller export or reopen the app.")); };
    worker.postMessage(content,[content]);
  });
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
