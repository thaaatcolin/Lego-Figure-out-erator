import { colours as catalog_colours } from "./catalog";
import { ColourMatcher } from "./colour_match";
import { NumberGroups } from "./faces";
import type { SceneGeometry } from "./types";

/** More parts than this are too many for a list, so the smallest ones share one entry. */
const most_components = 300;

export interface ComponentInfo {
  name: string;
  /** Outer size in source units, in the axis order of the scene. */
  size: [number, number, number];
  low: [number, number, number];
  triangles: number;
  /** Colour of the first triangle, 0..255. */
  rgb: [number, number, number];
}

/** Colours closer than this on every channel (0..255) are one appearance. CAD files often have near copies of a colour. */
const same_colour_limit = 4;
/** A body with more appearances than this has shading or a photo, not separate materials. */
const most_appearances = 40;
const most_parts = 65_535;

/** Copy some triangles into a new scene. The body numbers stay the same. */
export function pick_triangles(scene: SceneGeometry, triangles: ArrayLike<number>): SceneGeometry {
  const pick = <Type extends Float32Array | Uint8Array | Int16Array | Uint16Array | Uint32Array>(source: Type, stride: number): Type => {
    const result = new (source.constructor as new (length: number) => Type)(source.length > 0 ? triangles.length * stride : 0);
    if (source.length > 0) for (let at = 0; at < triangles.length; at++) result.set(source.subarray(triangles[at] * stride, (triangles[at] + 1) * stride), at * stride);
    return result;
  };
  return {
    ...scene,
    positions: pick(scene.positions, 9), colours: pick(scene.colours, 9), uvs: pick(scene.uvs, 6), texture_indices: pick(scene.texture_indices, 1),
    body_ids: scene.body_ids && pick(scene.body_ids, 1), part_ids: scene.part_ids && pick(scene.part_ids, 1), face_ids: scene.face_ids && pick(scene.face_ids, 1), paint: scene.paint && pick(scene.paint, 1),
    detail: scene.detail && pick(scene.detail, 1), glazing: scene.glazing && pick(scene.glazing, 1),
  };
}

/** Leave out the components that a person removed. */
export function without_components(scene: SceneGeometry, removed: ReadonlySet<number>): SceneGeometry {
  const { part_ids } = scene;
  if (!part_ids || removed.size === 0) return scene;
  const kept: number[] = [];
  part_ids.forEach((part, triangle) => {
    if (!removed.has(part)) kept.push(triangle);
  });
  if (kept.length === 0) throw new Error("Every component is removed. Restore at least one component.");
  return pick_triangles(scene, kept);
}

/** Give each triangle corner the number of the first corner at the same place. */
export function corner_numbers(positions: Float32Array): Uint32Array {
  // Welding tolerance depends on the model's size, not its distance from the CAD origin.
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index++) {
    const axis = index % 3;
    low[axis] = Math.min(low[axis], positions[index]);
    high[axis] = Math.max(high[axis], positions[index]);
  }
  const extent = Math.max(...high.map((value, axis) => value - low[axis]));
  const grid = extent > 0 ? 1e6 / extent : 1;
  const first_at = new Map<string, number>();
  return Uint32Array.from({ length: positions.length / 3 }, (_, corner) => {
    const key = `${Math.round(positions[3 * corner] * grid)},${Math.round(positions[3 * corner + 1] * grid)},${Math.round(positions[3 * corner + 2] * grid)}`;
    const first = first_at.get(key);
    if (first !== undefined) return first;
    first_at.set(key, corner);
    return corner;
  });
}

/**
 * Give a scene separate components.
 * First come the bodies. A body with several appearances then becomes one component per appearance.
 */
export function find_components(scene: SceneGeometry, grouping: "appearances" | "bodies" = "appearances"): SceneGeometry {
  const bodies = find_bodies(scene);
  // An appearance may be just one side of a closed solid. Only whole bodies are removable in the editor.
  if (grouping === "bodies") return { ...bodies, part_ids: bodies.body_ids, part_names: bodies.body_names };
  return find_parts(bodies);
}

/** Divide the bodies by their colour and texture. A window and its frame can be faces of one solid. */
function find_parts(scene: SceneGeometry): SceneGeometry {
  const { positions, colours, texture_indices, body_ids } = scene;
  const triangles = positions.length / 9;
  const body_names = scene.body_names ?? ["Model"];
  interface Appearance {
    texture: number;
    rgb: number[];
    triangles: number;
  }
  const appearances = body_names.map((): Appearance[] => []);
  const local = new Uint16Array(triangles);
  for (let triangle = 0; triangle < triangles; triangle++) {
    const found = appearances[body_ids?.[triangle] ?? 0];
    if (found.length > most_appearances) continue;
    const texture = texture_indices[triangle] ?? -1;
    // The first corner stands for the triangle. Colours inside a texture do not count.
    const rgb = [0, 1, 2].map((channel) => colours[9 * triangle + channel]);
    let index = found.findIndex((other) => other.texture === texture && (texture >= 0 || rgb.every((value, channel) => Math.abs(value - other.rgb[channel]) <= same_colour_limit)));
    if (index < 0) index = found.push({ texture, rgb, triangles: 0 }) - 1;
    found[index].triangles++;
    local[triangle] = index;
  }
  const part_names: string[] = [];
  const first_part = appearances.map((found, body) => {
    const first = part_names.length;
    if (found.length < 2 || found.length > most_appearances) part_names.push(body_names[body]);
    else {
      const names = found.map((appearance) => appearance_name(appearance, scene.colour_names));
      names.forEach((name, index) => {
        const copies = names.filter((other) => other === name).length;
        const number = names.slice(0, index + 1).filter((other) => other === name).length;
        part_names.push(`${name}${copies > 1 ? ` ${number}` : ""} (${body_names[body]})`);
      });
    }
    return first;
  });
  if (part_names.length < 2 || part_names.length > most_parts) return scene.body_ids ? { ...scene, part_ids: scene.body_ids, part_names: scene.body_names } : scene;
  const is_divided = appearances.map((found) => found.length <= most_appearances);
  return {
    ...scene, part_names,
    part_ids: Uint16Array.from({ length: triangles }, (_, triangle) => {
      const body = body_ids?.[triangle] ?? 0;
      return first_part[body] + (is_divided[body] ? local[triangle] : 0);
    }),
  };
}

const catalog_matcher = new ColourMatcher(catalog_colours.map((_, colour) => colour));

function appearance_name({ texture, rgb }: { texture: number; rgb: number[] }, names: Record<string, string> = {}): string {
  if (texture >= 0) return "Texture";
  return names[rgb.join(",")] ?? catalog_colours[catalog_matcher.match(rgb[0], rgb[1], rgb[2])].name;
}

/** Files such as STL hold one list of triangles without names. Triangles that share a corner belong to the same body. */
function find_bodies(scene: SceneGeometry): SceneGeometry {
  if (scene.body_ids) return scene;
  const corners = corner_numbers(scene.positions);
  const triangles = corners.length / 3;
  const groups = new NumberGroups(triangles);
  corners.forEach((first_corner, corner) => groups.join(Math.floor(corner / 3), Math.floor(first_corner / 3)));
  const counts = new Map<number, number>();
  for (let triangle = 0; triangle < triangles; triangle++) counts.set(groups.find(triangle), (counts.get(groups.find(triangle)) ?? 0) + 1);
  if (counts.size < 2) return scene;
  const roots = [...counts].sort((first, second) => second[1] - first[1]).map(([root]) => root);
  const is_grouped = roots.length > most_components;
  const last = Math.min(roots.length, most_components) - 1;
  const numbers = new Map(roots.map((root, index) => [root, Math.min(index, last)]));
  return {
    ...scene,
    body_ids: Uint16Array.from({ length: triangles }, (_, triangle) => numbers.get(groups.find(triangle))!),
    body_names: Array.from({ length: last + 1 }, (_, index) => (is_grouped && index === last ? `Small components (${roots.length - last})` : `Component ${index + 1}`)),
  };
}

export function list_components(scene: SceneGeometry): ComponentInfo[] {
  const names = scene.part_names ?? ["Model"];
  const low = names.map((): [number, number, number] => [Infinity, Infinity, Infinity]);
  const high = names.map((): [number, number, number] => [-Infinity, -Infinity, -Infinity]);
  const triangles = names.map(() => 0);
  const colours = names.map((): ComponentInfo["rgb"] => [160, 165, 169]);
  for (let triangle = 0; triangle * 9 < scene.positions.length; triangle++) {
    const body = scene.part_ids?.[triangle] ?? 0;
    if (triangles[body]++ === 0) colours[body] = [...scene.colours.subarray(9 * triangle, 9 * triangle + 3)] as ComponentInfo["rgb"];
    for (let index = 0; index < 9; index++) {
      const value = scene.positions[triangle * 9 + index];
      const axis = index % 3;
      if (value < low[body][axis]) low[body][axis] = value;
      if (value > high[body][axis]) high[body][axis] = value;
    }
  }
  return names.map((name, body) => ({
    name: name || `Component ${body + 1}`, triangles: triangles[body], rgb: colours[body], low: low[body],
    size: low[body].map((value, axis) => Math.max(0, high[body][axis] - value)) as [number, number, number],
  }));
}

/** Surface of the scene in square source units. */
export function surface_area({ positions }: SceneGeometry): number {
  let area = 0;
  for (let index = 0; index < positions.length; index += 9) {
    const [ux, uy, uz] = [positions[index + 3] - positions[index], positions[index + 4] - positions[index + 1], positions[index + 5] - positions[index + 2]];
    const [vx, vy, vz] = [positions[index + 6] - positions[index], positions[index + 7] - positions[index + 1], positions[index + 8] - positions[index + 2]];
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return area;
}
