import type { SceneGeometry } from "./types";

/**
 * Finds what a person can see of a source model.
 * Thin shells and closed containers become solid here, so the later stages can give them strong walls.
 */

export interface GridSize {
  nx: number;
  ny: number;
  nz: number;
}

/** `area` is the surface that the sample stands for, in square cells. */
export type SampleVisitor = (x: number, y: number, z: number, triangle: number, weight_b: number, weight_c: number, area: number) => void;

const clear = 0;
const surface = 1;
const outside = 2;
const interior = 3;
/** Empty voxels around the grid, so that the outside can go around the model. The surface and its neighbours can use two of them. */
const margin = 4;
/** The field uses fewer voxels per stud when a model needs more than this. */
const most_voxels = 60_000_000;

const normal: [number, number, number] = [0, 0, 0];

/** Unit normal of a triangle in the space of `points`. The result is valid until the next call. */
export function triangle_normal(points: Float32Array, triangle: number, scale_xy = 1): [number, number, number] {
  const at = triangle * 9;
  const [ux, uy, uz] = [(points[at + 3] - points[at]) * scale_xy, (points[at + 4] - points[at + 1]) * scale_xy, points[at + 5] - points[at + 2]];
  const [vx, vy, vz] = [(points[at + 6] - points[at]) * scale_xy, (points[at + 7] - points[at + 1]) * scale_xy, points[at + 8] - points[at + 2]];
  normal[0] = uy * vz - uz * vy;
  normal[1] = uz * vx - ux * vz;
  normal[2] = ux * vy - uy * vx;
  const length = Math.sqrt(normal[0] ** 2 + normal[1] ** 2 + normal[2] ** 2) || 1;
  for (let axis = 0; axis < 3; axis++) normal[axis] /= length;
  return normal;
}

/** Visit points on every triangle, at most about `spacing` cells apart. Narrow triangles get few rows, so they stay cheap. */
export function sample_surface(points: Float32Array, spacing: number, visit: SampleVisitor): void {
  for (let index = 0; index < points.length; index += 9) {
    const length_of = (from: number, to: number) =>
      Math.sqrt((points[index + to] - points[index + from]) ** 2 + (points[index + to + 1] - points[index + from + 1]) ** 2 + (points[index + to + 2] - points[index + from + 2]) ** 2);
    const [ab, bc, ca] = [length_of(0, 3), length_of(3, 6), length_of(6, 0)];
    const longest = Math.max(ab, bc, ca);
    const half = (ab + bc + ca) / 2;
    const area = Math.sqrt(Math.max(0, half * (half - ab) * (half - bc) * (half - ca)));
    // The rows run along the longest side. The tip is the corner across from it.
    const tip = longest === ab ? 2 : longest === bc ? 0 : 1;
    const rows = Math.max(1, Math.ceil((longest > 0 ? (2 * area) / longest : 0) / spacing));
    for (let row = 0; row < rows; row++) {
      const share = (row + 0.5) / rows;
      const columns = Math.max(1, Math.ceil((longest * (1 - share)) / spacing));
      const sample_area = (area * 2 * (1 - share)) / (rows * columns);
      for (let column = 0; column < columns; column++) {
        const first = ((column + 0.5) / columns) * (1 - share);
        const second = 1 - share - first;
        const weight_a = tip === 0 ? share : tip === 1 ? second : first;
        const weight_b = tip === 1 ? share : tip === 2 ? second : first;
        const weight_c = 1 - weight_a - weight_b;
        visit(
          weight_a * points[index] + weight_b * points[index + 3] + weight_c * points[index + 6],
          weight_a * points[index + 1] + weight_b * points[index + 4] + weight_c * points[index + 7],
          weight_a * points[index + 2] + weight_b * points[index + 5] + weight_c * points[index + 8],
          index / 9, weight_b, weight_c, sample_area,
        );
      }
    }
  }
}

/** `line` is the number of the line: first + count * second. */
export type HitVisitor = (line: number, depth: number, triangle: number, weight_b: number, weight_c: number, direction: number) => void;

/**
 * Send straight lines along one axis through a block of cells. Visit each place where a line goes through a triangle.
 * `counts` and `per_cell` give the cells and the lines per cell on the other two axes, in the order (axis + 1) % 3, (axis + 2) % 3.
 */
export function cast_lines(points: Float32Array, axis: number, counts: [number, number], per_cell: [number, number], visit: HitVisitor): void {
  const [first, second] = [(axis + 1) % 3, (axis + 2) % 3];
  const [lines_u, lines_v] = [counts[0] * per_cell[0], counts[1] * per_cell[1]];
  // The small offset keeps the lines away from edges that sit on round coordinates.
  const to_u = (index: number) => points[index + first] * per_cell[0] - 0.5 - 0.0137;
  const to_v = (index: number) => points[index + second] * per_cell[1] - 0.5 - 0.0091;
  for (let index = 0; index < points.length; index += 9) {
    const [au, av, bu, bv, cu, cv] = [to_u(index), to_v(index), to_u(index + 3), to_v(index + 3), to_u(index + 6), to_v(index + 6)];
    const area = (bu - au) * (cv - av) - (cu - au) * (bv - av);
    if (Math.abs(area) < 1e-12) continue;
    const end_u = Math.min(lines_u - 1, Math.max(au, bu, cu));
    const end_v = Math.min(lines_v - 1, Math.max(av, bv, cv));
    for (let v = Math.max(0, Math.ceil(Math.min(av, bv, cv))); v <= end_v; v++) {
      for (let u = Math.max(0, Math.ceil(Math.min(au, bu, cu))); u <= end_u; u++) {
        const weight_b = ((u - au) * (cv - av) - (cu - au) * (v - av)) / area;
        const weight_c = ((bu - au) * (v - av) - (u - au) * (bv - av)) / area;
        const weight_a = 1 - weight_b - weight_c;
        if (weight_a < 0 || weight_b < 0 || weight_c < 0) continue;
        visit(u + lines_u * v, weight_a * points[index + axis] + weight_b * points[index + 3 + axis] + weight_c * points[index + 6 + axis], index / 9, weight_b, weight_c, Math.sign(area));
      }
    }
  }
}

/** Mean point (3), normal (3), area or sheet flag, measured solid fraction. */
const stride = 8;

export class SurfaceField {
  /** Voxels per stud on the two flat axes. A voxel is one plate high, so three per stud give almost a cube. */
  readonly per_stud: number;
  private readonly width: number;
  private readonly depth: number;
  private readonly height: number;
  private readonly steps: number[];
  private readonly state: Uint8Array;
  /** Number of the surface voxel, or -1. */
  private readonly numbers: Int32Array;
  private planes = new Float32Array(stride * 4096);
  private plane_count = 0;

  constructor(private readonly points: Float32Array, private readonly size: GridSize, scene: SceneGeometry) {
    const cells = size.nx * size.ny * size.nz;
    this.per_stud = cells * 9 <= most_voxels ? 3 : cells * 4 <= most_voxels ? 2 : 1;
    this.width = size.nx * this.per_stud + 2 * margin;
    this.depth = size.ny * this.per_stud + 2 * margin;
    this.height = size.nz + 2 * margin;
    this.steps = [-1, 1, -this.width, this.width, -this.width * this.depth, this.width * this.depth];
    this.state = new Uint8Array(this.width * this.depth * this.height);
    this.numbers = new Int32Array(this.state.length).fill(-1);
    this.mark_surface();
    this.fill_solids(scene);
    this.flood_outside();
    this.orient_planes();
  }

  private voxel_at(x: number, y: number, z: number): number {
    const column = Math.min(this.width - 1, Math.max(0, Math.floor(x)));
    const row = Math.min(this.depth - 1, Math.max(0, Math.floor(y)));
    return column + this.width * (row + this.depth * Math.min(this.height - 1, Math.max(0, Math.floor(z))));
  }

  private to_voxels(value: number): number {
    return value * this.per_stud + margin;
  }

  private mark_surface(): void {
    let last = -1;
    sample_surface(this.points, 0.6 / this.per_stud, (cell_x, cell_y, cell_z, triangle, _b, _c, area) => {
      const z = cell_z + margin;
      const [x, y] = [this.to_voxels(cell_x), this.to_voxels(cell_y)];
      const voxel = this.voxel_at(x, y, z);
      let number = this.numbers[voxel];
      if (number < 0) {
        number = this.numbers[voxel] = this.plane_count++;
        this.state[voxel] = surface;
        if (this.plane_count * stride > this.planes.length) {
          const larger = new Float32Array(this.planes.length * 2);
          larger.set(this.planes);
          this.planes = larger;
        }
      }
      if (triangle !== last) triangle_normal(this.points, triangle, this.per_stud);
      last = triangle;
      // A tiny weight keeps the mean point valid for triangles without an area.
      const weight = area + 1e-9;
      const at = number * stride;
      this.planes[at] += (x - (voxel % this.width)) * weight;
      this.planes[at + 1] += (y - (Math.floor(voxel / this.width) % this.depth)) * weight;
      this.planes[at + 2] += (z - Math.floor(voxel / this.steps[5])) * weight;
      for (let axis = 0; axis < 3; axis++) this.planes[at + 3 + axis] += normal[axis] * weight;
      this.planes[at + 6] += weight;
    });
  }

  /**
   * Intersect each subcolumn with the individual solids before flooding. Winding is
   * counted within one body, so overlapping parts add material, even when their
   * triangle windings differ. An open ray cannot create a column of material.
   */
  private fill_solids({ body_ids, body_solids }: SceneGeometry): void {
    const { nx, ny, nz } = this.size;
    const n = this.per_stud;
    const columns = nx * n;
    const hits: ([number, number, number][] | undefined)[] = new Array(columns * ny * n);
    cast_lines(this.points, 2, [nx, ny], [n, n], (line, z, triangle, _b, _c, direction) => {
      const body = body_ids?.[triangle] ?? 0;
      if (body_solids?.[body] === false) return;
      (hits[line] ??= []).push([body, z, direction]);
    });
    const layer = this.width * this.depth;
    for (let line = 0; line < hits.length; line++) {
      const ray = hits[line];
      if (!ray || ray.length < 2) continue;
      ray.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const intervals: [number, number][] = [];
      for (let at = 0; at < ray.length;) {
        const body = ray[at][0];
        const saved = intervals.length;
        let winding = 0;
        let start = 0;
        do {
          const [, z, direction] = ray[at++];
          if (!winding) start = z;
          winding += direction;
          if (!winding && z > start) intervals.push([start, z]);
        } while (at < ray.length && ray[at][0] === body);
        if (winding) intervals.length = saved;
      }
      intervals.sort((a, b) => a[0] - b[0]);
      const base = margin + line % columns + this.width * (margin + Math.floor(line / columns)) + layer * margin;
      let end = 0;
      for (const [bottom, top] of intervals) {
        const low = Math.max(end, bottom);
        if (top <= low) continue;
        end = top;
        for (let z = Math.floor(low); z < top && z < nz; z++) {
          const voxel = base + z * layer;
          const fraction = Math.min(z + 1, top) - Math.max(z, low);
          if (this.state[voxel] === surface) this.planes[this.numbers[voxel] * stride + 7] += fraction;
          else if (fraction >= 0.5) this.state[voxel] = interior;
        }
      }
    }
  }

  private for_each_neighbour(voxel: number, visit: (neighbour: number) => void): void {
    const x = voxel % this.width;
    const y = Math.floor(voxel / this.width) % this.depth;
    if (x > 0) visit(voxel - 1);
    if (x < this.width - 1) visit(voxel + 1);
    if (y > 0) visit(voxel - this.width);
    if (y < this.depth - 1) visit(voxel + this.width);
    if (voxel >= this.steps[5]) visit(voxel + this.steps[4]);
    if (voxel < this.state.length - this.steps[5]) visit(voxel + this.steps[5]);
  }

  /**
   * Mark the space reachable from all six sides, including openings underneath.
   * An opening of less than about one stud does not lead inside, because bricks cannot show it.
   */
  private flood_outside(): void {
    const { state } = this;
    const is_wide = (voxel: number) => {
      if (this.per_stud === 1) return true;
      let is_free = true;
      this.for_each_neighbour(voxel, (neighbour) => {
        if (state[neighbour] === surface || state[neighbour] === interior) is_free = false;
      });
      return is_free;
    };
    let front: number[] = [];
    const start = state.length - 1;
    state[start] = outside;
    const open = [start];
    const enter = (voxel: number) => {
      if (state[voxel] !== clear) return;
      if (is_wide(voxel)) {
        state[voxel] = outside;
        open.push(voxel);
      } else front.push(voxel);
    };
    while (open.length > 0) this.for_each_neighbour(open.pop()!, enter);
    // Go up to the surface, and one stud into narrow slots.
    for (let step = 0; step <= this.per_stud; step++) {
      const next: number[] = [];
      for (const voxel of front) {
        if (state[voxel] !== clear) continue;
        state[voxel] = outside;
        this.for_each_neighbour(voxel, (neighbour) => {
          if (state[neighbour] === clear) next.push(neighbour);
        });
      }
      front = next;
    }
  }

  /** Turn each plane to the outside. A plane without one clear direction gets a zero normal. */
  private orient_planes(): void {
    const { planes, state, steps } = this;
    for (let voxel = 0; voxel < state.length; voxel++) {
      const number = this.numbers[voxel];
      if (number < 0) continue;
      const at = number * stride;
      const area = planes[at + 6];
      for (let axis = 0; axis < 3; axis++) planes[at + axis] /= area;
      const length = Math.sqrt(planes[at + 3] ** 2 + planes[at + 4] ** 2 + planes[at + 5] ** 2);
      let [front, back] = [0, 0];
      this.for_each_neighbour(voxel, (neighbour) => {
        if (state[neighbour] !== outside) return;
        const direction = steps.indexOf(neighbour - voxel);
        const axis = direction >> 1;
        let side = 0;
        for (let other = 0; other < 3; other++) side += ((other === axis ? (direction & 1 ? 1.5 : -0.5) : 0.5) - planes[at + other]) * planes[at + 3 + other];
        if (side > 0) front = Math.max(front, side);
        else back = Math.max(back, -side);
      });
      const is_sheet = length < 0.3 * area || (front > 0.35 * length && back > 0.35 * length);
      const sign = front >= back ? 1 : -1;
      for (let axis = 0; axis < 3; axis++) planes[at + 3 + axis] = is_sheet || front + back === 0 ? 0 : (sign * planes[at + 3 + axis]) / length;
      planes[at + 6] = is_sheet ? 1 : 0;
    }
  }

  /** Solid share of a surface voxel, 0..1. */
  private solid_share(voxel: number): number {
    const at = this.numbers[voxel] * stride;
    const { planes } = this;
    const measured = planes[at + 7];
    if (planes[at + 6] === 1) return Math.max(0.5, measured);
    const spread = Math.abs(planes[at + 3]) + Math.abs(planes[at + 4]) + Math.abs(planes[at + 5]);
    // Nothing outside touches this voxel.
    if (spread === 0) return 1;
    const distance = (0.5 - planes[at]) * planes[at + 3] + (0.5 - planes[at + 1]) * planes[at + 4] + (0.5 - planes[at + 2]) * planes[at + 5];
    return Math.min(1, Math.max(measured, 0.5 - distance / spread));
  }

  /** Solid share of each cell, 0..1. Closed spaces count as solid. */
  coverage(): Float32Array {
    const { nx, ny, nz } = this.size;
    const { per_stud } = this;
    const result = new Float32Array(nx * ny * nz);
    const share = 1 / (per_stud * per_stud);
    for (let z = 0; z < nz; z++) {
      for (let y = 0; y < ny * per_stud; y++) {
        const row = margin + this.width * (y + margin + this.depth * (z + margin));
        const cell_row = nx * (Math.floor(y / per_stud) + ny * z);
        for (let x = 0; x < nx * per_stud; x++) {
          const state = this.state[row + x];
          if (state === outside) continue;
          result[cell_row + Math.floor(x / per_stud)] += share * (state === surface ? this.solid_share(row + x) : 1);
        }
      }
    }
    return result;
  }

  /** True when a person can look into this place. The values are in cells. */
  is_outside(x: number, y: number, z: number): boolean {
    return this.state[this.voxel_at(this.to_voxels(x), this.to_voxels(y), z + margin)] === outside;
  }
}
