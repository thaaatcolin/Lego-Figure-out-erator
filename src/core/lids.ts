import type { FixedPiece } from "./articulate";
import { colours, is_available, is_common, parts } from "./catalog";
import { list_components, pick_triangles } from "./components";
import { add_base, add_tile_layer, hollow_out, join_loose_bodies, resize_grid } from "./prepare_volume";
import { empty_cell } from "./types";
import type { DesignParameters, SceneGeometry, VoxelGrid } from "./types";

export type Section = "tub" | "lid";

/** Recognize a horizontal cover at the top of a container. A name alone (e.g. a car's gas cap) isn't enough. */
export function lid_body(scene: SceneGeometry): number | undefined {
  const eligible = (name: string, id: number) => scene.lid_id === undefined ? /\b(lid|top cover)\b/i.test(name) : id === scene.lid_id;
  if (!scene.body_names?.some(eligible) || !scene.body_ids) return;
  const components = list_components({ ...scene, part_ids: scene.body_ids, part_names: scene.body_names });
  for (const [id, lid] of components.entries()) {
    if (!lid.triangles || !eligible(lid.name,id)) continue;
    const [width, depth, height] = lid.size;
    if (height > Math.min(width, depth) * 0.6) continue;
    const body = components.filter((c, i) => i !== id && c.triangles).sort((a,b) => b.size[0]*b.size[1] - a.size[0]*a.size[1])[0];
    if (!body || body.size[2] <= height) continue;
    if (![0,1].every(a => Math.abs(lid.size[a] - body.size[a]) < 0.18 * body.size[a]
      && Math.abs(lid.low[a] - body.low[a]) < 0.12 * body.size[a])) continue;
    const top = body.low[2] + body.size[2];
    if (lid.low[2] >= top - 0.2 * body.size[2] && lid.low[2] <= top + 0.04 * body.size[2] && lid.low[2] + height >= top) return id;
  }
}

export function split_lid(scene: SceneGeometry, id: number): SceneGeometry[] {
  const sets: number[][] = [[], []];
  scene.body_ids!.forEach((body, t) => sets[Number(body === id)].push(t));
  return sets.map(ids => pick_triangles(scene, ids));
}

function most_used(grid: VoxelGrid, fallback: number): number {
  const counts = new Int32Array(colours.length);
  for (const c of grid.cells) if (c >= 0) counts[c]++;
  return counts.reduce((best, count, i) => count > counts[best] ? i : best, fallback);
}

/** Find bounded single-column losses in the low floor. Guards against filling drain holes or the open top.
 * The deliberately preserved air of a user-selected opening always wins. */
export function mend_floor(grid: VoxelGrid, fallback: number): number {
  const { nx, ny, nz, cells } = grid;
  const layer = nx * ny;
  const depth = Math.min(nz, Math.max(2, Math.ceil(0.12 * nz)));
  const bottom = new Int16Array(layer).fill(-1);
  let changed = 0;
  for (let i = 0; i < layer; i++) for (let z = 0; z < depth; z++) {
    if (cells[i + layer * z] === empty_cell) continue;
    bottom[i] = z;
    break;
  }
  for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
    const i = x + y * nx;
    if (bottom[i] >= 0) continue;
    const around = [-nx, -1, 1, nx].map(delta => bottom[i + delta]);
    if (Math.min(...around) < 0 || Math.max(...around) - Math.min(...around) > 2) continue;
    const at = i + layer * Math.round(around.reduce((a,b) => a+b) / 4);
    if (grid.features?.[at] === 1) continue;
    cells[at] = fallback;
    grid.coverage[at] = 255;
    changed++;
  }
  return changed;
}

/** Lay a smooth seat on the rim. The four single studs are the only clutch points. */
function seat(grid: VoxelGrid, seam: number, rim: Set<number>, fallback: number, common: boolean): FixedPiece[] | undefined {
  const { nx, ny } = grid;
  const layer = nx * ny;
  const fixed: FixedPiece[] = [];
  const allowed = common ? is_common : is_available;
  const options = parts.flatMap(({ kind, length, width }, part) => kind === "tile" && width === 1 ? [{ part, length }] : []).sort((a,b) => b.length-a.length);
  const plate = parts.findIndex(p => p.kind === "plate" && p.length === 1 && p.width === 1);
  const add = (i: number, part: number, colour: number, length: number, along_x: boolean) => {
    fixed.push({ takes_cells: true, piece: {
      part, colour, x: i % nx, y: Math.floor(i / nx), z: seam - 1, size_z: 1, size_x: along_x ? length : 1, size_y: along_x ? 1 : length,
      mounted_on: -1, facing: 0, group: 0,
    } });
    for (let j = 0; j < length; j++) {
      const at = i + j * (along_x ? 1 : nx);
      rim.delete(at);
      grid.cells[at + (seam - 1) * layer] = colour;
    }
  };
  if (!allowed(plate, fallback)) return;
  for (const u of [0.16, 0.84]) for (const v of [0.05, 0.95]) {
    const distance = (i: number) => (i % nx - u * (nx - 1)) ** 2 + (Math.floor(i / nx) - v * (ny - 1)) ** 2;
    const i = [...rim].sort((a, b) => distance(a) - distance(b))[0];
    if (i === undefined || distance(i) > (0.35 * Math.min(nx, ny)) ** 2) return;
    add(i, plate, fallback, 1, true);
  }
  const black = colours.findIndex(c => c.name === "Black");
  for (const i of rim) {
    let placed = false;
    search: for (const colour of [fallback, black]) for (const { part, length } of options) {
      if (!allowed(part, colour)) continue;
      for (const along_x of [true, false]) {
        if (along_x && i % nx + length > nx) continue;
        let j = 1;
        while (j < length && rim.has(i + j * (along_x ? 1 : nx))) j++;
        if (j < length) continue;
        add(i, part, colour, length, along_x);
        placed = true;
        break search;
      }
    }
    if (!placed) return;
  }
  return fixed;
}

/** Clip both solids to one seating plane and build them independently at exactly the same scale.
 * There are no undercuts. Every column of the lid can translate straight up. */
export function fit_lid(body: VoxelGrid, cover: VoxelGrid, parameters: DesignParameters, notes: string[], base_colour: number) {
  const { nx, ny, nz } = body;
  if (nx < 6 || ny < 6 || nz < 6) return;
  const layer = nx * ny;
  const bottom = cover.cells.findIndex(c => c !== empty_cell);
  const top = body.cells.findLastIndex(c => c !== empty_cell);
  if (bottom < 0 || top < 0) return;
  const seam = Math.min(nz - 2, Math.round((Math.floor(bottom / layer) + Math.floor(top / layer) + 1) / 2));
  if (seam < 4) return;
  const a = most_used(body, parameters.base_colour), b = most_used(cover, a);
  const tub = resize_grid(body, nx, ny, nz, 0,0,0);
  const lid = resize_grid(cover, nx, ny, nz, 0,0,0);
  tub.cells.fill(empty_cell, layer * (seam - 1));
  lid.cells.fill(empty_cell, 0, layer * seam);
  tub.coverage.fill(0, layer * (seam - 1));
  lid.coverage.fill(0, 0, layer * seam);
  const masks = [tub, lid].map((grid, group) => {
    const marks = grid.features ??= new Uint8Array(grid.cells.length);
    if (group === 0) marks.fill(1, (seam - 1) * layer);
    else marks.fill(1, 0, seam * layer);
    return marks;
  });
  // Preserve the CAD corner radii by using the projected seat, rather than its bounding rectangle.
  const inside = new Set<number>();
  const rim = new Set<number>();
  for (let i = 0; i < layer; i++) {
    const at = i + seam * layer;
    const wall = [2,3].some(d => tub.cells[at - d * layer] !== empty_cell);
    // A recessed centre may be well below the rim. Project the whole cover
    // before clipping it to the seating plane, including the recessed material.
    let roof = false;
    for (let k=i+Math.floor(bottom/layer)*layer;k<cover.cells.length;k+=layer) {
      if (cover.cells[k] !== empty_cell) { roof = true; break; }
    }
    if (!roof && !wall) continue;
    if (wall && masks[0][at - 2 * layer] !== 1 && masks[1][at] !== 1) rim.add(i);
    if (roof || wall) inside.add(i);
  }
  if (inside.size < 0.55 * layer || rim.size < 8 || rim.size > inside.size * 0.85) return;
  const set = (grid: VoxelGrid, at: number, colour: number) => {
    if (grid.features![at] === 1) return;
    if (grid.cells[at] < 0) grid.cells[at] = colour;
    grid.coverage[at] = 255;
    grid.features![at] = 2;
  };
  for (const i of inside) {
    const at = i + seam * layer;
    // A two-plate web allows cross-bonding even when the CAD lid is thinner than one plate.
    set(lid, at, b);
    set(lid, at + layer, b);
    if (!rim.has(i)) continue;
    masks[0][at - layer] = 0;
    set(tub, at - 2 * layer, a);
    set(tub, at - layer, a);
  }
  mend_floor(tub, a);
  const fixed = seat(tub, seam, rim, a, parameters.colour_mode === "common");
  if (!fixed) return;
  for (const grid of [tub,lid]) {
    const joined = join_loose_bodies(grid, 1, false);
    if (joined.dropped) notes.push("Some isolated detail could not connect to its half of the container.");
    if (parameters.hollow) hollow_out(grid, parameters.shell_studs + Number(parameters.stability === "strong"), parameters.reinforce || parameters.stability === "strong");
  }
  const thickness = parameters.base_plate === "always" ? 2 : 0;
  const grid_height = nz + thickness + 4;
  const base = thickness ? add_base(tub, { min_x:0, min_y:0, max_x:nx-1, max_y:ny-1 }, thickness, base_colour) : tub;
  const upper = parameters.use_tiles ? add_tile_layer(lid, parameters.lock_height ? nz - 1 : undefined) : lid;
  const groups = [base, upper].map((grid, group) => {
    const expanded = resize_grid(grid, nx + 2, ny + 2, grid_height, 1, 1, group ? thickness : 0);
    const mark = expanded.features!;
    const limit = (nx + 2) * (ny + 2) * (seam + thickness);
    if (group) mark.fill(1, 0, limit);
    else mark.fill(1, limit);
    return { grid: expanded };
  });
  for (const { piece } of fixed) { piece.x++; piece.y++; piece.z += thickness; }
  notes.push("The lid lifts straight up. Build it separately, then press it onto the four exposed rim studs. The tiles let it release.");
  return { groups, fixed, joints: [], band_origin: thickness, base_plates: thickness, lid_at: seam + thickness };
}
