import { corner_numbers } from "./components";
import { same_shape, shape_signatures } from "./features";
import { colours } from "./catalog";
import { rgb_to_oklab } from "./colour_match";
import { sample_colour } from "./voxelize";
import type { SceneGeometry } from "./types";

/** Joins numbers into groups. */
export class NumberGroups {
  private readonly parents: Int32Array;

  constructor(count: number) {
    this.parents = Int32Array.from({ length: count }, (_, index) => index);
  }

  find(index: number): number {
    const { parents } = this;
    while (parents[index] !== index) index = parents[index] = parents[parents[index]];
    return index;
  }

  join(first: number, second: number): void {
    this.parents[this.find(first)] = this.find(second);
  }
}

/** Two triangles of one component that share an edge. */
interface SharedEdges {
  first: number[];
  second: number[];
  /** Angle between the triangles in degrees. 0 means that they are flat. */
  angles: number[];
}

/**
 * Finds the face around a triangle.
 * STEP files keep the faces of the CAD model. In a mesh file, a face ends at a sharp edge.
 */
export class FaceFinder {
  /** True when the faces come from the file. Then the angle has no effect. */
  readonly is_exact: boolean;
  private edges: SharedEdges | undefined;
  private found: { angle: number; ids: ArrayLike<number> } | undefined;
  private normals?: Float32Array;

  constructor(private readonly scene: SceneGeometry) {
    this.is_exact = scene.face_ids !== undefined;
  }

  /** Every triangle of the face that holds this triangle. */
  face_of(triangle: number, sharp_angle: number, match: FaceMatch = {}): number[] {
    const { body_ids, paint } = this.scene;
    const { mode = "single", same_body = false, tolerance = 0, removed } = match;
    const body = body_ids?.[triangle] ?? 0;
    const ids = mode === "smooth" || !this.is_exact ? this.ids_at(sharp_angle) : this.scene.face_ids!;
    const sample = (at: number): [number, number, number] => {
      const chosen = paint?.[at] ?? -1;
      return chosen >= 0 ? colours[chosen].rgb : sample_colour(this.scene, at, 1 / 3, 1 / 3);
    };
    const target = mode === "colour" ? rgb_to_oklab(...sample(triangle)) : undefined;
    const matches_colour = (at: number) => {
      if (!target) return false;
      const lab = rgb_to_oklab(...sample(at));
      return Math.hypot(lab[0] - target[0], lab[1] - target[1], lab[2] - target[2]) <= tolerance;
    };
    const in_plane = mode === "plane" ? this.plane_test(triangle) : undefined;
    const key = (t: number) => (body_ids?.[t] ?? 0) * 0x100000000 + ids[t];
    const signatures = mode === "shape" ? shape_signatures(this.scene.positions, key) : undefined;
    const matching = new Set<number>();
    if (signatures) {
      const source = signatures.get(key(triangle))!;
      for (const [id, shape] of signatures) if (same_shape(source, shape)) matching.add(id);
    }
    const face: number[] = [];
    for (let other = 0; other < ids.length; other++) {
      const other_body = body_ids?.[other] ?? 0;
      if (removed?.has(this.scene.part_ids?.[other] ?? 0) || (same_body && other_body !== body)) continue;
      const selected = signatures ? matching.has(key(other)) : in_plane ? in_plane(other) : target ? matches_colour(other) : other_body === body && ids[other] === ids[triangle];
      if (selected) face.push(other);
    }
    return face;
  }

  count(triangles: ReadonlySet<number>, sharp_angle: number): number {
    if (triangles.size === 0) return 0;
    const ids = this.scene.face_ids ?? this.ids_at(sharp_angle);
    const unique = new Set<number>();
    for (const triangle of triangles) unique.add((this.scene.body_ids?.[triangle] ?? 0) * 0x100000000 + ids[triangle]);
    return unique.size;
  }

  private plane_test(triangle: number): (other: number) => boolean {
    const { positions } = this.scene;
    const normals = this.normals ??= triangle_normals(positions);
    const [x, y, z] = normals.subarray(3 * triangle, 3 * triangle + 3);
    const distance = (at: number) => x * positions[at] + y * positions[at + 1] + z * positions[at + 2];
    const plane = distance(9 * triangle);
    let extent = 0;
    for (let at = 0; at < positions.length; at += 3) extent = Math.max(extent, Math.abs(distance(at) - plane));
    const tolerance = Math.max(1e-6, extent * 0.0001);
    return (other) => {
      const n = other * 3;
      if (Math.abs(x * normals[n] + y * normals[n + 1] + z * normals[n + 2]) < 0.99996) return false;
      for (let at = other * 9; at < other * 9 + 9; at += 3) if (Math.abs(distance(at) - plane) > tolerance) return false;
      return true;
    };
  }

  private ids_at(angle: number): ArrayLike<number> {
    if (this.found?.angle !== angle) {
      this.edges ??= find_shared_edges(this.scene, this.normals ??= triangle_normals(this.scene.positions));
      const { first, second, angles } = this.edges;
      const triangles = this.scene.positions.length / 9;
      const groups = new NumberGroups(triangles);
      for (let edge = 0; edge < angles.length; edge++) if (angles[edge] <= angle) groups.join(first[edge], second[edge]);
      this.found = { angle, ids: Int32Array.from({ length: triangles }, (_, triangle) => groups.find(triangle)) };
    }
    return this.found.ids;
  }
}

export interface FaceMatch {
  mode?: "single" | "smooth" | "plane" | "colour" | "shape";
  same_body?: boolean;
  /** Euclidean distance in OKLab. Zero selects exact matches. */
  tolerance?: number;
  removed?: ReadonlySet<number>;
}

function find_shared_edges({ positions, body_ids, colours, texture_indices }: SceneGeometry, normals: Float32Array): SharedEdges {
  const corners = corner_numbers(positions);
  const edges: SharedEdges = { first: [], second: [], angles: [] };
  /** The last triangle on each edge. The sign gives the direction of the edge in that triangle. */
  const known = new Map<number, number>();
  for (let triangle = 0; triangle * 3 < corners.length; triangle++) {
    for (let side = 0; side < 3; side++) {
      const from = corners[3 * triangle + side];
      const to = corners[3 * triangle + ((side + 1) % 3)];
      if (from === to) continue;
      const key = Math.min(from, to) * corners.length + Math.max(from, to);
      const entry = known.get(key);
      const direction = from < to ? 1 : -1;
      known.set(key, direction * (triangle + 1));
      if (entry === undefined) continue;
      const other = Math.abs(entry) - 1;
      if (body_ids && body_ids[other] !== body_ids[triangle]) continue;
      if (texture_indices[other] !== texture_indices[triangle]) continue;
      // A flush window and its surrounding panel can meet without a sharp edge.
      const start = 3 * (3 * triangle + side);
      const other_start = [0, 1, 2].find((index) => corners[3 * other + index] === from)!;
      const mate = 3 * (3 * other + other_start);
      if ([0, 1, 2].some((channel) => Math.abs(colours[start + channel] - colours[mate + channel]) > 4)) continue;
      // Neighbours use a shared edge in opposite directions. Otherwise one of them is inside out.
      const flip = Math.sign(entry) === direction ? -1 : 1;
      const cosine = [0, 1, 2].reduce((sum, axis) => sum + normals[3 * triangle + axis] * normals[3 * other + axis], 0) * flip;
      edges.first.push(other);
      edges.second.push(triangle);
      edges.angles.push((Math.acos(Math.min(1, Math.max(-1, cosine))) * 180) / Math.PI);
    }
  }
  return edges;
}

/** Unit normals. A triangle without area gets zeros, so it joins no face. */
function triangle_normals(positions: Float32Array): Float32Array {
  const normals = new Float32Array(positions.length / 3);
  for (let index = 0; index < positions.length; index += 9) {
    const [ux, uy, uz] = [positions[index + 3] - positions[index], positions[index + 4] - positions[index + 1], positions[index + 5] - positions[index + 2]];
    const [vx, vy, vz] = [positions[index + 6] - positions[index], positions[index + 7] - positions[index + 1], positions[index + 8] - positions[index + 2]];
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...normal) || 1;
    normals.set(normal.map((value) => value / length), index / 3);
  }
  return normals;
}
