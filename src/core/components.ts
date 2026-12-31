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
}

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
    body_ids: scene.body_ids && pick(scene.body_ids, 1), face_ids: scene.face_ids && pick(scene.face_ids, 1), paint: scene.paint && pick(scene.paint, 1),
  };
}

/** Leave out the components that a person removed. */
export function without_components(scene: SceneGeometry, removed: ReadonlySet<number>): SceneGeometry {
  const { body_ids } = scene;
  if (!body_ids || removed.size === 0) return scene;
  const kept: number[] = [];
  body_ids.forEach((body, triangle) => {
    if (!removed.has(body)) kept.push(triangle);
  });
  if (kept.length === 0) throw new Error("Every component is removed. Restore at least one component.");
  return pick_triangles(scene, kept);
}

/** Give each triangle corner the number of the first corner at the same place. */
export function corner_numbers(positions: Float32Array): Uint32Array {
  let extent = 0;
  for (const value of positions) extent = Math.max(extent, Math.abs(value));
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
 * Give a scene separate components. Files such as STL hold one list of triangles without names.
 * Triangles that share a corner belong to the same component.
 */
export function find_components(scene: SceneGeometry): SceneGeometry {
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
  const names = scene.body_names ?? ["Model"];
  const low = names.map((): [number, number, number] => [Infinity, Infinity, Infinity]);
  const high = names.map((): [number, number, number] => [-Infinity, -Infinity, -Infinity]);
  const triangles = names.map(() => 0);
  for (let triangle = 0; triangle * 9 < scene.positions.length; triangle++) {
    const body = scene.body_ids?.[triangle] ?? 0;
    triangles[body]++;
    for (let index = 0; index < 9; index++) {
      const value = scene.positions[triangle * 9 + index];
      const axis = index % 3;
      if (value < low[body][axis]) low[body][axis] = value;
      if (value > high[body][axis]) high[body][axis] = value;
    }
  }
  return names.map((name, body) => ({
    name: name || `Component ${body + 1}`, triangles: triangles[body], low: low[body],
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
