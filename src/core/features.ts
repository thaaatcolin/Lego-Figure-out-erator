import { find_components } from "./components";
import { colours } from "./catalog";
import type { SceneGeometry } from "./types";

export interface MaterialRegion {
  name: string;
  body: number;
  area: number;
  rgb: number[];
  triangles: number[];
}

/** Infer glazing only from explicit CAD names. A glass body with a painted frame needs
 * material-level names. A dark color alone could equally be rubber or trim. */
export function match_glazing(scene: SceneGeometry): SceneGeometry {
  const { body_ids, body_names, colour_names, colours: c, texture_indices } = scene;
  const by_name = (name: string) => colours.findIndex(entry => entry.name === name);
  const clear = by_name("Trans-Clear"), smoked = by_name("Trans-Black"), blue = by_name("Trans-Light Blue");
  const named = new Map<string, number>();
  for (const [rgb, name] of Object.entries(colour_names ?? {})) {
    if (/\b(glass|windscreen|windshield|glazing)\b/i.test(name)) {
      named.set(rgb, /smok|tint|dark/i.test(name) ? smoked : /blue/i.test(name) ? blue : clear);
    }
  }
  const uniform = new Map<number, number>();
  body_names?.forEach((name, body) => {
    if (/(?:^|[ /_-])(glass|windshield|glazing|windscreen)(?:[. ]\d+)?$/i.test(name)) uniform.set(body, -1);
  });
  if (uniform.size === 0 && named.size === 0) return scene;
  for (let t = 0; uniform.size && t * 9 < c.length; t++) {
    const body = body_ids?.[t] ?? 0;
    const first = uniform.get(body);
    if (first === undefined) continue;
    const i = 9 * t;
    const rgb = (c[i] << 16) | (c[i+1] << 8) | c[i+2];
    if (texture_indices[t] >= 0 || (first !== -1 && first !== rgb)) uniform.delete(body);
    else uniform.set(body, rgb);
  }
  const glazing = new Int16Array(c.length / 9).fill(-1);
  for (let t = 0; t < glazing.length; t++) {
    if ((scene.paint?.[t] ?? -1) >= 0 || texture_indices[t] >= 0) continue;
    const i = 9 * t;
    const material = named.size ? named.get(c[i] + "," + c[i+1] + "," + c[i+2]) : undefined;
    if (material !== undefined) glazing[t] = material;
    else if (uniform.has(body_ids?.[t] ?? 0)) glazing[t] = c[i] + c[i+1] + c[i+2] < 3 * 110 ? smoked : clear;
  }
  const glass_bodies = Uint8Array.from(body_names ?? [], (_, body) => Number(uniform.has(body)));
  return { ...scene, glazing, glass_bodies };
}

/** A separate paint index. Structural identifiers never change when selecting glass, trim or a panel. */
export function material_regions(scene: SceneGeometry) {
  const { part_names, part_ids } = find_components(scene, "appearances");
  const by_body = (scene.body_names ?? ["Model"]).map(() => [] as number[]);
  const regions: MaterialRegion[] = [];
  const { positions: p } = scene;
  for (let t = 0; t * 9 < p.length; t++) {
    const id = part_ids?.[t] ?? 0;
    const body = scene.body_ids?.[t] ?? 0;
    if (!regions[id]) {
      by_body[body].push(id);
      const name = part_names?.[id] ?? "Model";
      const suffix = " (" + scene.body_names?.[body] + ")";
      regions[id] = {
        body, name: name.endsWith(suffix) ? name.slice(0, -suffix.length) : name, area: 0,
        rgb: Array.from(scene.colours.subarray(t * 9, t * 9 + 3)), triangles: [],
      };
    }
    regions[id].triangles.push(t);
    regions[id].area += triangle_area(p, t * 9);
  }
  for (const ids of by_body) ids.sort((a, b) => regions[b].area - regions[a].area);
  return { ids: part_ids, regions, by_body };
}

export function triangle_area(p: Float32Array, i: number): number {
  const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
  const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

/** Surface moments of a body or face, independent of translation, rotation, mirroring and triangulation. */
export interface Signature {
  area: number;
  centre: number[];
  moment: number;
  radius: number;
  spread: number;
}

export function shape_signatures(p: Float32Array, key: (triangle: number) => number): Map<number, Signature> {
  const result = new Map<number, Signature>();
  for (let i = 0; i < p.length; i += 9) {
    const id = key(i / 9);
    let s = result.get(id);
    if (!s) result.set(id, s = { area: 0, centre: [0, 0, 0], moment: 0, radius: 0, spread: 0 });
    const a = triangle_area(p, i);
    s.area += a;
    for (let k = 0; k < 3; k++) s.centre[k] += a * (p[i + k] + p[i + k + 3] + p[i + k + 6]) / 3;
  }
  for (const s of result.values()) if (s.area > 0) for (let k = 0; k < 3; k++) s.centre[k] /= s.area;
  // Integrate the squared distance to the centroid exactly over each triangle.
  const moments = new Map<number, Float64Array>();
  const u = new Float64Array(9);
  for (let i = 0; i < p.length; i += 9) {
    const id = key(i / 9);
    const s = result.get(id)!;
    if (s.area === 0) continue;
    const weight = triangle_area(p, i) / (12 * s.area);
    let m = moments.get(id);
    if (!m) moments.set(id, m = new Float64Array(9));
    for (let j = 0; j < 9; j++) u[j] = p[i + j] - s.centre[j % 3];
    for (let j = 0; j < 9; j += 3) s.radius = Math.max(s.radius, u[j] ** 2 + u[j + 1] ** 2 + u[j + 2] ** 2);
    for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) {
      m[j * 3 + k] += weight * (u[j] * u[k] + u[j + 3] * u[k + 3] + u[j + 6] * u[k + 6]
        + (u[j] + u[j + 3] + u[j + 6]) * (u[k] + u[k + 3] + u[k + 6]));
    }
  }
  for (const [id, m] of moments) {
    const s = result.get(id)!;
    s.moment = m[0] + m[4] + m[8];
    s.spread = Math.hypot(...m);
  }
  return result;
}

/** Matching is a selection aid. The user can add or remove individual hits before applying changes. */
export function same_shape(a: Signature, b: Signature): boolean {
  const close = (x: number, y: number, epsilon: number) => Math.abs(x - y) <= epsilon * Math.max(x, y);
  return a.area > 0 && close(a.area, b.area, 0.015) && close(a.moment, b.moment, 0.015)
    && close(a.radius, b.radius, 0.025) && close(a.spread, b.spread, 0.015);
}
