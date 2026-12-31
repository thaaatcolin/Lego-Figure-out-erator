import { corner_numbers } from "./components";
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

/** Average number of faces per component in a CAD file. Even a cylinder has three. */
const least_faces = 3;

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

  constructor(private readonly scene: SceneGeometry) {
    // An example made from an STL file has about one connected surface per component, so its numbers are not faces.
    this.is_exact = scene.face_ids !== undefined && new Set(scene.face_ids).size >= least_faces * (scene.body_names?.length ?? 1);
  }

  /** Every triangle of the face that holds this triangle. */
  face_of(triangle: number, sharp_angle: number): number[] {
    const ids = this.is_exact ? this.scene.face_ids! : this.ids_at(sharp_angle);
    const face: number[] = [];
    for (let other = 0; other < ids.length; other++) if (ids[other] === ids[triangle]) face.push(other);
    return face;
  }

  private ids_at(angle: number): ArrayLike<number> {
    if (this.found?.angle !== angle) {
      this.edges ??= find_shared_edges(this.scene);
      const { first, second, angles } = this.edges;
      const triangles = this.scene.positions.length / 9;
      const groups = new NumberGroups(triangles);
      for (let edge = 0; edge < angles.length; edge++) if (angles[edge] <= angle) groups.join(first[edge], second[edge]);
      this.found = { angle, ids: Int32Array.from({ length: triangles }, (_, triangle) => groups.find(triangle)) };
    }
    return this.found.ids;
  }
}

function find_shared_edges({ positions, body_ids }: SceneGeometry): SharedEdges {
  const corners = corner_numbers(positions);
  const normals = triangle_normals(positions);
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
