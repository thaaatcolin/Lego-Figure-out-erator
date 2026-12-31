import { parts } from "../src/core/catalog";
import { ldraw_placement } from "../src/core/exports";
import type { BrickModel } from "../src/core/types";

// Independent dimensions and BrickLink pairings. Source coordinates are relative to
// the tire centre, outward positive. The two LDraw offsets refer to the part origins.
const sizes: Record<string, [rim: string, shaft: string, diameter: number, width: number, centre: number, rim_origin: number, tyre_origin: number, bore: number]> = {
  "18977": ["18976", "24316", 24, 12, 14, -2.4, 0, -2.4],
  "92402": ["18976", "24316", 30.4, 14, 14, -2.4, 0, -2.4],
  "56898": ["56904", "24316", 43.2, 14, 11.8, 0, 0, 4],
  "55976": ["56145", "87083", 56, 26, 17.8, 0, 0, 4],
  "32019": ["86652", "24316", 62.4, 20, 14.8, -3.8, -3.8, -3.8],
  "44771": ["49294", "15462", 68.8, 36, 22.8, 0, 0, 8],
  "56907": ["49294", "15462", 81.6, 36, 22.8, 0, 0, 8],
};

/** Check the actual side insertion path as well as each axle stack. Assumes a
 * complete cylindrical sweep and even counts studs on smooth pieces, conservatively. */
export function check_wheels({ pieces, nx, ny }: BrickModel): string[] {
  const errors: string[] = [];
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-5;
  const cylinders: { axis: number; mid: number; along: number; r: number; width: number }[] = [];
  pieces.forEach((p, id) => {
    if (parts[p.part].kind !== "tyre") return;
    const spec = sizes[parts[p.part].rebrickable];
    if (!spec) { errors.push("Unverified tire pair"); return; }
    const [wheel, axle, diameter, width, centre, datum_w, datum_t, bore] = spec;
    const rim = pieces[p.mounted_on], shaft = pieces[rim?.mounted_on], bearing = pieces[shaft?.mounted_on];
    const fail = (message: string) => errors.push("Tire " + id + " " + message);
    if (!bearing || parts[bearing.part].rebrickable !== "3700" || parts[shaft.part].rebrickable !== axle || parts[rim.part].rebrickable !== wheel) {
      fail("has the wrong bearing, axle or rim");
      return;
    }
    const sign = p.facing < 2 ? 1 : -1;
    const axis = p.facing % 2, along = 1 - axis;
    const base = [(bearing.x + bearing.size_x / 2) * 8, (bearing.y + bearing.size_y / 2) * 8];
    const r = diameter / 2, mid = base[axis] + sign * centre;
    if (mid < width / 2 || mid + width/2 > (axis ? ny : nx)*8) fail("extends past the declared envelope");
    if (!close(bearing.z * 3.2 + 5.6, r)) fail("does not touch the ground");
    if ([bearing.size_x, bearing.size_y][axis] !== 1) fail("bearing is rotated the wrong way");
    const spacer = pieces.find(q => q.mounted_on === rim.mounted_on && parts[q.part].kind === "wheel_bush");
    if (!!spacer !== (wheel === "18976")) fail("has incorrect spacer");
    const length = axle === "15462" ? 40 : axle === "24316" ? 24 : 32;
    const start = -4.8 - (spacer ? 4 : 0);
    if (start + length < centre + bore + 3 - 1e-6) fail("does not engage enough of the rim bore");
    for (const [part, offset] of [[p, centre + datum_t], [rim, centre + datum_w], [shaft, start + length/2], [spacer, -6]] as const) {
      if (!part) continue;
      const { origin, matrix } = ldraw_placement(part);
      const xy = [origin[0] * 0.4, origin[2] * 0.4];
      const a = part === shaft ? 0 : 2;
      if (!close(xy[axis], base[axis] + sign * offset) || !close(xy[along], base[along]) || !close(-origin[1] * 0.4, r) ||
          matrix[axis * 6 + a] !== -sign || matrix[4] !== 1) fail("has an incorrect LDraw transform on " + parts[part.part].rebrickable);
    }
    for (const other of cylinders) {
      if (axis === other.axis && Math.abs(mid - other.mid) < (width + other.width) / 2 &&
          Math.abs(base[along] - other.along) < r + other.r) fail("intersects another tire");
    }
    cylinders.push({ mid, axis, along: base[along], r, width });
    pieces.forEach((q, other) => {
      if (q.wheel_set !== undefined && q.mounted_on >= 0) return;
      const low = [q.x * 8, q.y * 8];
      const high = [low[0] + q.size_x * 8, low[1] + q.size_y * 8];
      const gap = Math.max(0, low[along] - base[along], base[along] - high[along]);
      const vertical = Math.max(0, q.z*3.2 - r, r - (q.z+q.size_z)*3.2 - 1.8);
      const dist = Math.hypot(gap,vertical);
      const out = sign * ((sign > 0 ? high : low)[axis] - base[axis]);
      const inward = sign * ((sign > 0 ? low : high)[axis] - base[axis]);
      if (out > centre - width / 2 - 0.1 && dist < r + 0.4) fail("would strike piece " + other + " while sliding onto the axle");
      if (q !== bearing && inward < -4.01 && out > start + 0.01 && dist < (spacer ? 3.6 : 3.2)) fail("has a blocked stop at " + other);
    });
  });
  return errors;
}
