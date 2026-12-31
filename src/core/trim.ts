import type { SceneGeometry } from "./types";

/** A strip needs different materials on the same body. Distinct parts that
 * happen to line up in projection are not a stripe. */
export function has_material_edges(scene: SceneGeometry): boolean {
  if (!scene.has_colour || !scene.face_ids) return false;
  const { colours, body_ids, texture_indices } = scene;
  const first = new Int32Array(scene.body_names?.length ?? 1).fill(-1);
  for (let t = 0; t * 9 < colours.length; t++) {
    if (texture_indices[t] >= 0) continue;
    const body = body_ids?.[t] ?? 0;
    const i = t * 9;
    const rgb = (colours[i] << 16) | (colours[i+1] << 8) | colours[i+2];
    if (first[body] < 0) first[body] = rgb;
    else if (first[body] !== rgb) return true;
  }
  return false;
}

/** Side-on samples of one visible CAD surface. Positive entries index the existing
 * cell/color votes. Zero is empty or ineligible (for example, a simplified face). */
export class TrimSamples {
  readonly hits: Float64Array;
  private readonly width: number;
  private readonly height: number;

  constructor(nx: number, ny: number, private readonly samples: [number, number], private readonly colours: number) {
    this.width = nx * samples[0];
    this.height = ny * samples[1];
    this.hits = new Float64Array(this.width * this.height);
  }

  /** A pillar or light bar can straddle two cells and lose both majority votes.
   * Trace a narrow strip in each direction, and give its central sample a single
   * additional face vote. Only existing surface cells can receive this color. */
  reinforce(votes: Map<number, number>, weight: number): void {
    this.scan(this.width, this.height, 1, this.width, this.samples[0], this.samples[1], votes, weight);
    this.scan(this.height, this.width, this.width, 1, this.samples[1], this.samples[0], votes, weight);
  }

  private scan(length: number, rows: number, dx: number, dy: number, along: number, across: number,
               votes: Map<number, number>, weight: number): void {
    const { hits, colours } = this;
    const line = new Uint8Array(length);
    const colour = (at: number) => hits[at] ? (hits[at] - 1) % colours : -1;
    // Permit a band of at most one and a half plates or studs. At a bevel a
    // single ray can miss the shape where both incident triangles round away.
    const max_width = Math.floor(1.5 * across);
    for (let y = 1; y < rows - 1; y++) {
      const first = y * dy;
      for (let x = 0; x < length; x++) {
        const i = first + x * dx;
        const c = colour(i);
        line[x] = 0;
        if (c < 0) continue;
        let a = 0, b = 0;
        while (a < max_width && a < y && colour(i - (a+1)*dy) === c) a++;
        if (a >= max_width || a === y) continue;
        while (a+b < max_width && y+b+1 < rows && colour(i + (b+1)*dy) === c) b++;
        // Both sides must be on a real surface. A lone silhouette edge is not trim.
        if (a+b >= max_width || y+b+1 >= rows) continue;
        const lo = i - (a+1)*dy, hi = i + (b+1)*dy;
        if (!hits[lo] && (y === a+1 || !hits[lo-dy] || colour(lo-dy) === c)) continue;
        if (!hits[hi] && (y+b+2 >= rows || !hits[hi+dy] || colour(hi+dy) === c)) continue;
        if (a === b || a+1 === b) line[x] = c+1;
      }
      for (let x = 0; x < length;) {
        const c = line[x];
        const start = x++;
        if (!c) continue;
        while (x < length && line[x] === c) x++;
        if (x - start < 3 * along) continue;
        // Require at least half a cell of evidence at the ends. Each hit
        // already contains the color as well as its precise receiving cell.
        for (let k = start; k < x;) {
          const end = Math.min(x, (Math.floor(k/along)+1)*along);
          if (2*(end-k) >= along) {
            const key = hits[first + Math.floor((k+end-1)/2)*dx] - 1;
            votes.set(key, (votes.get(key) ?? 0) + weight);
          }
          k = end;
        }
      }
    }
  }
}
