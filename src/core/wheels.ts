import type { FixedPiece } from "./articulate";
import { colours, find_part, is_available, is_common, parts } from "./catalog";
import { ColourMatcher } from "./colour_match";
import { list_components, pick_triangles } from "./components";
import { add_tile_layer, hollow_out, join_loose_bodies, resize_grid } from "./prepare_volume";
import { empty_cell, plate_height_mm, stud_pitch_mm } from "./types";
import type { DesignParameters, Facing, Piece, SceneGeometry, VoxelGrid } from "./types";
import type { Bounds } from "./voxelize";
import { bearing, half_bush, hole_height, needs_spacer, wheel_dimensions, wheel_sets } from "./wheel_parts";
import type { WheelSet } from "./wheel_parts";

interface Candidate {
  id: number;
  axis: number;
  diameter: number;
  centre: number[];
  named: boolean;
  rim: number;
}

interface Axle {
  axis: number;
  pair: Candidate[];
  centre: number;
}

interface Chassis {
  scene: SceneGeometry;
  axles: Axle[];
  diameter: number;
}

const black = colours.findIndex(c => c.name === "Black");
const grey = colours.findIndex(c => c.name === "Light Bluish Gray");
const dark = colours.findIndex(c => c.name === "Dark Bluish Gray");

/** Use the original solid boundaries. A tread can be a single body with the wheel, or surround separate rims.
 * A cylinder is only a tire candidate when it lies near the ground and has a matching opposite on the same axle. */
export function detect_wheels(scene: SceneGeometry, bounds: Bounds): Chassis | undefined {
  if (!scene.body_ids || !scene.body_names || scene.body_names.length < 3) return;
  const info = list_components({ ...scene, part_names: scene.body_names, part_ids: scene.body_ids });
  const centre = (id: number) => info[id].size.map((s,a) => info[id].low[a] + s / 2);
  const candidates: Candidate[] = [];
  const first = new Int32Array(info.length).fill(-1);
  scene.body_ids.forEach((id, t) => { if (first[id] === -1) first[id] = t; });
  const outer = /(?:t[iy]re|pneu|reifen|neum[aá]tico)/i;
  const axle_part = /wheel|rim|hub|roue|tyre|tire/i;
  for (const [id, { name, size, low, triangles }] of info.entries()) {
    const axis = size[0] < size[1] ? 0 : 1;
    const diameter = size[2];
    if (!triangles || diameter <= 0 || size[axis] > diameter * 0.75 || size[axis] < diameter * 0.07
        || Math.abs(diameter - size[1-axis]) > diameter * 0.12 || low[2] - bounds.min[2] > diameter * 0.24) continue;
    const named = outer.test(name) || /wheel/i.test(name);
    if (!named && (triangles < 40 || diameter > bounds.size[2] * 0.85)) continue;
    if (scene.detail?.[first[id]] === 2) continue;
    const c = centre(id);
    let rim = (scene.paint?.[first[id]] ?? -1);
    if (rim < 0) rim = dark;
    candidates.push({ id, axis, diameter, centre: c, named, rim });
  }
  candidates.sort((a,b) => b.diameter - a.diameter);
  // Landing legs and small round feet occur in pairs too. Prefer explicit tire names throughout a vehicle.
  const named_tires = candidates.filter(c => outer.test(info[c.id].name));
  const axles: Axle[] = [];
  const exclude = new Set<number>();
  for (const left of candidates) {
    if (named_tires.length && !named_tires.includes(left)) continue;
    const { axis, centre: c, diameter: d, named } = left;
    if (exclude.has(left.id) || axles.length && axles[0].axis !== axis) continue;
    const other = (named_tires.length ? named_tires : candidates).find(r => r.axis === axis && !exclude.has(r.id) && Math.abs(d - r.diameter) < 0.07 * d &&
      Math.abs(c[axis] - r.centre[axis]) > d && Math.abs(c[1-axis] - r.centre[1-axis]) < 0.12*d && Math.abs(c[2] - r.centre[2]) < 0.09*d &&
      (named && r.named || r.named === named && Math.abs(info[left.id].triangles - info[r.id].triangles) <= 0.06 * info[left.id].triangles));
    if (!other) continue;
    const pair = [left, other].sort((a,b) => a.centre[axis] - b.centre[axis]);
    const mid = (left.centre[1-axis] + other.centre[1-axis]) / 2;
    if (axles.some(a => Math.abs(a.centre - mid) < d * 0.86)) continue;
    for (const w of pair) {
      exclude.add(w.id);
      for (const [id, body] of info.entries()) {
        if (!body.triangles || id === w.id || !axle_part.test(body.name)) continue;
        const p = centre(id);
        if (Math.abs(p[axis] - w.centre[axis]) > 0.35*d || Math.hypot(p[2] - w.centre[2], p[1-axis] - w.centre[1-axis]) > 0.1 * d ||
            Math.max(...body.size) > 1.1*d) continue;
        exclude.add(id);
        if (/rim|disc/i.test(body.name)) {
          const paint = scene.paint?.[first[id]] ?? -1;
          w.rim = paint >= 0 ? paint : body.rgb[0] > 180 ? grey : dark;
        }
      }
    }
    axles.push({ axis, pair, centre: mid });
  }
  if (!axles.length || (axles.length === 1 && !axles[0].pair.every(w => w.named))) return;
  if (axles.some(a => a.pair.some(w => Math.abs(w.diameter / axles[0].pair[0].diameter - 1) > 0.2))) return;
  if (axles.length > 1 && !axles[0].pair.some(w => w.named)) {
    // Reject square feet: most outer vertices of a wheel must follow its circle.
    const edge = new Uint32Array(info.length), corner = new Uint32Array(info.length);
    const map = new Map(axles.flatMap(a => a.pair.map(w => [w.id, w] as const)));
    scene.body_ids.forEach((id,t) => {
      const w = map.get(id);
      if (!w) return;
      for (let k = 9*t; k < 9*t + 9; k+=3) {
        const a = 1-w.axis;
        const radius = 2 * Math.hypot(scene.positions[k+a] - w.centre[a], scene.positions[k+2] - w.centre[2]) / w.diameter;
        if (radius >= 0.86 && radius <= 1.1) edge[id]++;
        if (radius > 1.1) corner[id]++;
      }
    });
    for (const id of map.keys()) if (edge[id] < info[id].triangles / 4 || corner[id] > edge[id] * 0.06) return;
  }
  const kept: number[] = [];
  scene.body_ids.forEach((id,t) => { if (!exclude.has(id)) kept.push(t); });
  if (!kept.length) return;
  return { scene: pick_triangles(scene, kept), axles, diameter: axles[0].pair[0].diameter };
}

interface Station {
  along: number;
  cross: number;
  facing: Facing;
  rim: number;
}

export interface WheelPlan {
  stations: Station[];
  set: WheelSet;
}

export function wheel_plan(chassis: Chassis, bounds: Bounds, scales: number[], parameters: DesignParameters): WheelPlan | undefined {
  const wanted = chassis.diameter * scales[2];
  const axis = chassis.axles[0].axis;
  const counts = bounds.size.map((v,a) => Math.round(v * scales[a] / (a === 2 ? plate_height_mm : stud_pitch_mm)));
  const to_studs = (n: number, a: number) => (n-bounds.min[a])*scales[a]/stud_pitch_mm;
  const common = parameters.colour_mode === "common";
  const sets = wheel_sets.filter(s => s.diameter >= wanted * 0.66 && s.diameter <= wanted * 1.34 &&
    (!common || is_common(s.tyre, black) && is_common(s.wheel, black)))
    .sort((a,b) => Number(parts[b.tyre].rebrickable === parameters.preferred_tyre) -
      Number(parts[a.tyre].rebrickable === parameters.preferred_tyre) ||
      Math.abs(a.diameter - wanted) - Math.abs(b.diameter - wanted));
  for (const set of sets) {
    const stations: Station[] = [];
    const offset = wheel_dimensions(set.tyre).offset;
    const clearance = (offset + set.width / 2) / stud_pitch_mm;
    let valid = true;
    const r = set.diameter / (2 * stud_pitch_mm);
    if (Math.round((set.diameter/2 - hole_height) / plate_height_mm) + 5 >= counts[2]) continue;
    for (const axle of chassis.axles) {
      const along = Math.max(Math.ceil(r), Math.min(counts[1-axis] - Math.ceil(r), Math.round(to_studs(axle.centre,1-axis))));
      if (along < r || along + r > counts[1-axis] || stations.some(s => Math.abs(along - s.along) * stud_pitch_mm < set.diameter + 0.8)) { valid = false; break; }
      const crosses = axle.pair.map((w,k) => {
        const centre = to_studs(w.centre[axis], axis);
        const ideal = Math.round(centre + (k ? -1 : 1)*offset / stud_pitch_mm - 0.5);
        const from_edge = Math.ceil(clearance - 0.5);
        return k ? Math.min(ideal, counts[axis] - 1 - from_edge) : Math.max(ideal, from_edge);
      });
      if (crosses[1] - crosses[0] < 5) { valid = false; break; }
      for (const k of [0,1]) stations.push({ along, cross: crosses[k], facing: (axis + (k ? 0 : 2)) as Facing, rim: axle.pair[k].rim });
    }
    if (valid && stations.length) return { stations, set };
  }
}

/** Remove the swept cylinder, including stud height, all the way to the side of the vehicle.
 * Mount each bearing to a cross-plate so that the axle stop has its own empty pocket. */
export function fit_wheels(raw: VoxelGrid, plan: WheelPlan, parameters: DesignParameters, notes: string[], apply: (colour: number) => number) {
  const { nx,ny,nz } = raw;
  const layer = nx * ny;
  const grid = resize_grid(raw,nx,ny,nz,0,0,0);
  const { cells, coverage } = grid;
  const keep = grid.features ??= new Uint8Array(cells.length);
  const fixed: FixedPiece[] = [];
  const { stations, set } = plan;
  const radius = set.diameter/2;
  const z = Math.round((radius - hole_height)/plate_height_mm);
  const cap = find_part("plate",3,2);
  const axle_colour = colours.findIndex((_,id) => is_available(set.axle,id));
  const rims = colours.flatMap((_,id) => is_available(set.wheel,id) && (parameters.colour_mode !== "common" || is_common(set.wheel,id)) ? [id] : []);
  const matching = new ColourMatcher(rims);
  const blocked = (i: number) => {
    if (keep[i] === 2) return false;
    keep[i] = 1;
    cells[i] = empty_cell;
    coverage[i] = 0;
    return true;
  };
  for (const { along,cross,facing,rim } of stations) {
    const axis = facing%2, sign = facing < 2 ? 1 : -1;
    const spot = (s: number, a: number, h: number) => (axis ? a + nx*s : s + nx*a) + h*layer;
    const place = (s: number, a: number, h: number, width: number, height: number, part: number, colour: number, mounted_on = -1) => {
      const p: Piece = {
        part, colour, x: axis ? a : s, y: axis ? s : a, z: h,
        size_x: axis ? 2 : width, size_y: axis ? width : 2, size_z: height, facing,
        group: 0, mounted_on, ...(part === cap ? {} : {wheel_set:set.tyre}),
      };
      return fixed.push({piece:p, takes_cells: mounted_on < 0}) - 1;
    };
    // Distance from the swept circle to the closest point of each stud cell.
    for (let a = 0; a < (axis ? nx : ny); a++) {
      const da = Math.max(0, Math.abs(a + 0.5 - along) - 0.5) * stud_pitch_mm;
      if (da > radius + 0.6) continue;
      for (let h = 0; h < nz; h++) {
        const dz = Math.max(0, radius - (h+1)*plate_height_mm - 1.8, h*plate_height_mm - radius);
        if (Math.hypot(da,dz) > radius + 0.6) continue;
        for (let s = cross+sign; s >= 0 && s < (axis ? ny : nx); s += sign) {
          if (!blocked(spot(s,a,h))) return;
        }
      }
    }
    const fill = (i: number) => {
      if (keep[i] === 1) return false;
      cells[i] = black;
      coverage[i] = 255;
      keep[i] = 2;
      return true;
    };
    for (const a of [along-1, along]) {
      for (let h = z; h < z+3; h++) {
        if (!blocked(spot(cross-sign,a,h)) || !fill(spot(cross,a,h))) return;
      }
      for (let inward = 0; inward < 3; inward++) if (!fill(spot(cross-sign*inward,a,z+3))) return;
      // Continue the hanger vertically into the first solid layer of the chassis.
      const s = cross - 2*sign;
      let level = z+4;
      while (level < nz && cells[spot(s,a,level)] === empty_cell) level++;
      if (level < nz && level <= z+4+Math.ceil(radius/plate_height_mm)) {
        for (let h=z+4; h<level; h++) if (!fill(spot(s,a,h))) return;
      }
    }
    const holder = place(cross,along-1,z,1,3,bearing,black);
    place(Math.min(cross, cross-2*sign),along-1,z+3,3,1,cap,black);
    const shaft = place(cross,along-1,z,1,3,set.axle,axle_colour,holder);
    if (needs_spacer(set)) place(cross,along-1,z,1,3,half_bush,grey,shaft);
    const choice = apply(rim);
    const rim_colour = rims.includes(choice) ? choice : matching.match(...colours[choice].rgb);
    const wheel = place(cross,along-1,z,1,3,set.wheel,rim_colour,shaft);
    place(cross,along-1,z,1,3,set.tyre,black,wheel);
  }
  const joined = join_loose_bodies(grid,1,false);
  // A dropped bearing cannot hold hardware. Retry the standard layout if the interface was lost.
  if (fixed.some(({piece:p,takes_cells}) => takes_cells && grid.cells[p.x + nx*(p.y+ny*p.z)] === empty_cell)) return;
  if (joined.bridged) notes.push("Added " + joined.bridged + " internal connection" + (joined.bridged > 1 ? "s" : "") + " to the chassis.");
  if (joined.dropped) notes.push(joined.dropped + " isolated chassis detail" + (joined.dropped > 1 ? "s" : "") + " could not be attached at this scale.");
  if (parameters.hollow) hollow_out(grid, parameters.shell_studs + Number(parameters.stability === "strong"), parameters.reinforce || parameters.stability === "strong");
  const tiled = parameters.use_tiles ? add_tile_layer(grid, parameters.lock_height ? nz-1 : undefined) : grid;
  const expanded = resize_grid(tiled,nx+2,ny+2,tiled.nz+3,1,1,0);
  for (const { piece } of fixed) { piece.x++; piece.y++; }
  if (parameters.preferred_tyre && parts[set.tyre].rebrickable !== parameters.preferred_tyre) {
    notes.push("Your preferred tire was outside the scale, clearance or color limits. The closest compatible set is shown.");
  }
  notes.push(`${stations.length} wheel assemblies · ${set.diameter} mm tires #${parts[set.tyre].bricklink}, rims #${parts[set.wheel].bricklink}. Fit each stopped axle from inside its Technic brick before installing the brick.`);
  return {groups:[{ grid: expanded }], fixed, joints: [], band_origin: 0, base_plates: 0};
}
