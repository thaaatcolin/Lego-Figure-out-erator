import { build_rig } from "./articulate";
import { brace_overhangs } from "./brace";
import type { FixedPiece, RiggedGrid } from "./articulate";
import { brick_colours, colours, common_colours } from "./catalog";
import { apply_palette, choose_reduced_palette, ColourMatcher, count_colours } from "./colour_match";
import { reduce_pieces, reinforce_weak_joints, repair_connections } from "./connect";
import { pick_triangles } from "./components";
import { bom_cost, make_bom } from "./exports";
import { crop_to_content, image_to_grid, remove_background } from "./image_volume";
import { mass_centres, test_joints } from "./joint_test";
import { match_glazing } from "./features";
import { Layout } from "./layout";
import { purchase_list } from "./inventory";
import { use_stock } from "./stock_layout";
import { fit_lid, lid_body, mend_floor, split_lid } from "./lids";
import { detect_wheels, fit_wheels, wheel_plan } from "./wheels";
import { equipment, hardware_bounds } from "./wheel_parts";
import type { LayoutOptions } from "./layout";
import { add_base, add_tile_layer, filled_range, ground_contact, hollow_out, join_loose_bodies, resize_grid, trim_grid } from "./prepare_volume";
import type { Rectangle } from "./prepare_volume";
import { make_random } from "./random";
import { plan_steps } from "./sequence";
import { finish_surfaces } from "./special";
import { analyse_stability, build_joints } from "./stability";
import { empty_cell, envelope_mm, plate_height_mm, stud_pitch_mm } from "./types";
import type {
  BrickModel, DesignParameters, GenerationResult, JointDefinition, ModelJoint, PaletteEntry, Piece, ProgressCallback, RasterImage, SceneGeometry, Source, VoxelGrid,
} from "./types";
import { scene_bounds, voxelize } from "./voxelize";

const colour_named = (name: string) => colours.findIndex((colour) => colour.name === name);
const filler_colour = colour_named("Light Bluish Gray");
const base_plate_colour = colour_named("Dark Bluish Gray");
const smallest_size_studs = 3;
const largest_size_studs = envelope_mm / stud_pitch_mm;
/** One pin or one turntable carries each moving part. In a larger model the parts are far too heavy for that. */
export const largest_moving_mm = 24 * 25.4;

export const default_parameters: DesignParameters = {
  sizing: "pieces",
  max_width_mm: 200,
  max_depth_mm: 200,
  max_height_mm: 200,
  lock_width: false,
  lock_depth: false,
  lock_height: false,
  keep_proportions: true,
  target_pieces: 500,
  max_cost: 60,
  piece_style: "bricks_and_plates",
  use_slopes: true,
  use_tiles: false,
  use_side_studs: false,
  use_special: true,
  use_wheels: true,
  preferred_tyre: "",
  removable_lids: true,
  use_inventory: true,
  inventory: [],
  colour_mode: "full",
  colour_count: 6,
  base_colour: colour_named("Light Bluish Gray"),
  colour_swaps: [],
  joints: [],
  hollow: true,
  shell_studs: 2,
  reinforce: true,
  stability: "balanced",
  base_plate: "auto",
  image_mode: "mosaic",
  image_depth_studs: 4,
  remove_background: true,
  dither: false,
  pieces_per_step: 0,
  seed: 1,
};

interface PreparedGroup {
  grid: VoxelGrid;
  reserved?: Uint8Array;
}

interface PreparedGrid {
  lid_at?: number;
  /** One entry per rigid group. All of them share one coordinate system. */
  groups: PreparedGroup[];
  fixed: FixedPiece[];
  joints: ModelJoint[];
  band_origin: number;
  base_plates: number;
  notes: string[];
  changes: ColourChanges;
}

/** Turn a size in studs into cells that are ready for bricks. The size is the longest side of the model. */
type GridBuilder = (size_studs: number) => PreparedGrid;

export function generate(source: Source, parameters: DesignParameters, on_progress: ProgressCallback = () => {}): GenerationResult {
  if (parameters.piece_style === "bricks") {
    parameters = { ...parameters, use_slopes: false, use_tiles: false, use_side_studs: false, use_special: false, use_wheels: false, removable_lids: false };
  }
  on_progress("Reading the shape", 0.02);
  const { build_grid: build_new_grid, limit_size, is_size_set } = make_grid_builder(source, parameters);
  let last: { size: number; prepared: PreparedGrid } | undefined;
  const build_grid: GridBuilder = (wanted) => {
    if (last?.size !== wanted) last = { size: wanted, prepared: build_new_grid(wanted) };
    return last.prepared;
  };
  let size = limit_size;
  if (parameters.sizing !== "size" && !is_size_set) size = search_size(build_grid, parameters, on_progress);
  if (source.type === "scene" && !is_size_set) size = fit_limits(build_grid, size, parameters);

  let result = build_model(build_grid(size), parameters, on_progress);
  // Repairs can add pieces, so check the cost limit on the finished model.
  for (let attempt = 0; attempt < 4 && parameters.sizing === "cost" && !is_size_set && result.cost > parameters.max_cost && size > smallest_size_studs; attempt++) {
    size = Math.max(smallest_size_studs, size * Math.min(0.96, Math.sqrt(parameters.max_cost / result.cost)));
    result = build_model(build_grid(size), parameters, on_progress);
  }
  if (is_size_set && parameters.sizing !== "size") {
    const is_over = parameters.sizing === "cost" && result.cost > parameters.max_cost;
    result.notes.push(`The locked dimensions set the size, so the ${parameters.sizing === "cost" ? "cost ceiling" : "piece target"} ${is_over ? "is not met" : "has no effect"}. Turn off "Keep proportions" to let the other dimensions change.`);
  } else if (parameters.sizing === "cost" && result.cost > parameters.max_cost) {
    result.notes.push("The cost limit is too low for this shape. This is the smallest model that keeps it.");
  }
  if (result.model.joints.length > 0 && result.stability.balance_margin_mm < 0 && parameters.base_plate === "auto") {
    // The finished pieces can stand on a smaller area than the shape, so this model needs a base after all.
    return generate(source, { ...parameters, base_plate: "always" }, on_progress);
  }
  if (parameters.inventory.length && parameters.use_inventory) {
    on_progress("Matching your parts", 0.98);
    result = use_stock(result, parameters);
  }
  if (source.type === "scene" && source.section) {
    if (!result.model.pieces.some(p => p.section === "lid")) {
      const id = lid_body(source.scene);
      if (id === undefined) throw new Error("Choose a model with a separate horizontal lid.");
      const isolated = generate({ type: "scene", scene: split_lid(source.scene, id)[Number(source.section === "lid")] }, parameters, on_progress);
      isolated.notes.push("The lid seat did not fit. This part was scaled independently. Use more pieces and allow plates to match both halves.");
      return isolated;
    }
    result = isolate_section(result, source.section, parameters);
  }
  on_progress("Done", 1);
  return result;
}

/** Export either half without changing the source scale, bond pattern, or seating footprint. */
export function isolate_section(result: GenerationResult, section: "lid" | "tub", parameters: DesignParameters): GenerationResult {
  const ids = new Map<number, number>();
  const pieces = result.model.pieces.flatMap((p,id) => {
    if ((p.section ?? "tub") !== section) return [];
    ids.set(id, ids.size);
    const next = { ...p };
    delete next.section;
    return [next];
  });
  if (!pieces.length) throw new Error("No pieces in this section.");
  for (const p of pieces) if (p.mounted_on >= 0) p.mounted_on = ids.get(p.mounted_on)!;
  const model = compact(pieces, []);
  const links = build_joints(model);
  const bom = make_bom(pieces);
  const palette = result.palette.map(entry => ({ ...entry, pieces: pieces.filter(p => p.colour === entry.colour).length })).filter(entry => entry.pieces);
  return {
    model, bom, palette, cost: bom_cost(bom), size_mm: outer_size(model), stability: analyse_stability(model, links),
    root: plan_steps(model, links, parameters.pieces_per_step),
    notes: [`Showing only the ${section}. The piece target, size and scale apply to the assembled container so both halves fit.`],
  };
}

/** The limits that a person set, or the build envelope. */
function size_limits({ sizing, lock_width, lock_depth, lock_height, max_width_mm, max_depth_mm, max_height_mm }: DesignParameters): number[] {
  const locked = [lock_width, lock_depth, lock_height];
  return [max_width_mm, max_depth_mm, max_height_mm].map((limit, axis) => (sizing === "size" || locked[axis] ? Math.min(limit, envelope_mm) : envelope_mm));
}

/** A base or a joint can make the model larger than the source. Use a smaller source size until the result is inside the limits. */
function fit_limits(build_grid: GridBuilder, start: number, parameters: DesignParameters): number {
  const limits = size_limits(parameters);
  const cell_sizes = [stud_pitch_mm, stud_pitch_mm, plate_height_mm];
  let size = start;
  for (let round = 0; round < 4; round++) {
    const cells = content_size(build_grid(size));
    const share = Math.min(...cells.map((count, axis) => (limits[axis] + 1e-6) / (count * cell_sizes[axis])));
    if (share >= 1 || size <= smallest_size_studs) break;
    size = Math.max(smallest_size_studs, size * Math.min(share, 0.995));
  }
  return size;
}

function allowed_colours(parameters: DesignParameters): number[] {
  const base = parameters.colour_mode === "common" ? common_colours : colours.map((_, index) => index);
  return parameters.piece_style === "bricks" ? base.filter((colour) => brick_colours.includes(colour)) : base;
}

/** Decide how large each axis is, then build the grid. */
function make_grid_builder(source: Source, parameters: DesignParameters): { build_grid: GridBuilder; limit_size: number; is_size_set: boolean } {
  const is_flat = source.type === "image" && parameters.image_mode !== "standing";
  const vertical_step = parameters.piece_style === "bricks" ? 3 : 1;
  const shape = source.type === "image" ? make_image_shape(source.image, parameters, vertical_step) : make_scene_shape(source.scene, parameters, vertical_step);
  const side_tiles = parameters.use_side_studs ? 2 * plate_height_mm : 0;
  const tile_plate = parameters.use_tiles && !is_flat ? plate_height_mm : 0;
  const limits = size_limits(parameters).map((limit, axis) => (axis < 2 ? limit - side_tiles : limit));
  const pitches = [stud_pitch_mm, stud_pitch_mm, plate_height_mm * vertical_step];
  const steps = [1, 1, vertical_step];
  const natural = shape.proportions;
  const locked = [parameters.lock_width, parameters.lock_depth, parameters.lock_height].map((is_locked, axis) => is_locked && natural[axis] > 0);
  const targets = limits.map((limit, axis) => Math.max(1, Math.min(Math.round(limit / pitches[axis]), Math.floor(envelope_mm / pitches[axis] + 1e-6))) * steps[axis]);

  // A locked axis has a known scale. The other axes follow it, or follow the size.
  const cell_sizes = [stud_pitch_mm, stud_pitch_mm, plate_height_mm];
  const locked_scales = locked.flatMap((is_locked, axis) => (is_locked ? [(targets[axis] * cell_sizes[axis]) / natural[axis]] : []));
  const free_limits = limits.map((limit, axis) => {
    if (locked[axis] || natural[axis] === 0) return Infinity;
    const whole = axis === 2 ? Math.max(pitches[2], limit - tile_plate) : Math.max(1, Math.floor(limit / stud_pitch_mm + 1e-6)) * stud_pitch_mm;
    return whole / natural[axis];
  });

  const wanted_scale = locked_scales.length > 0 && parameters.keep_proportions ? Math.exp(locked_scales.reduce((sum, scale) => sum + Math.log(scale), 0) / locked_scales.length) : undefined;
  const largest_scale = Math.min(...natural.map((length, axis) => (length > 0 && !locked[axis] ? (envelope_mm - (axis === 2 ? tile_plate + 6 * plate_height_mm : 3 * stud_pitch_mm)) / length : Infinity)));
  const is_cut = wanted_scale !== undefined && wanted_scale > largest_scale;
  const shared_scale = is_cut ? largest_scale : wanted_scale;

  const build_grid: GridBuilder = (size) => {
    const extents = natural.map((length, axis) => (locked[axis] ? targets[axis] * cell_sizes[axis] : length * (shared_scale ?? size * stud_pitch_mm)));
    let best = shape.build(extents);
    if (!locked.includes(true)) return best;
    if (is_cut) best.notes.push("The other dimensions follow the locked one, and one of them reaches 96 inches. It stays inside that limit, so the proportions change.");
    // A base, a tile layer or a removed detail changes the outer size. Correct the source size until the result is exact.
    const errors_of = (prepared: PreparedGrid) => content_size(prepared).map((cells, axis) => (locked[axis] ? targets[axis] - cells : 0));
    let errors = errors_of(best);
    const total = (values: number[]) => values.reduce((sum, value) => sum + Math.abs(value), 0);
    for (let round = 0; round < 6 && total(errors) > 0; round++) {
      errors.forEach((error, axis) => (extents[axis] = Math.max(cell_sizes[axis], extents[axis] + error * cell_sizes[axis])));
      const next = shape.build(extents);
      const next_errors = errors_of(next);
      if (total(next_errors) <= total(errors_of(best))) best = next;
      errors = next_errors;
    }
    const names = ["width", "depth", "height"].filter((_, axis) => errors_of(best)[axis] !== 0);
    if (names.length > 0) best.notes.push(`The ${names.join(" and ")} could not match the locked value exactly.`);
    return protect_locked_edges(best, locked);
  };
  const free_size = Math.min(...free_limits) / stud_pitch_mm;
  return { build_grid, limit_size: Number.isFinite(free_size) ? free_size : 1, is_size_set: shared_scale !== undefined || locked.every((is_locked, axis) => is_locked || natural[axis] === 0) };
}

interface SourceShape {
  /** Size of each axis relative to the longest one. 0 means that the axis has a fixed thickness. */
  proportions: number[];
  /** Build cells for an outer size in millimetres. */
  build: (extents_mm: number[]) => PreparedGrid;
}

function make_image_shape(image: RasterImage, parameters: DesignParameters, vertical_step: number): SourceShape {
  const matcher = new ColourMatcher(allowed_colours(parameters));
  const is_standing = parameters.image_mode === "standing";
  const clean = parameters.remove_background && is_standing ? crop_to_content(remove_background(image)) : image;
  const longest = Math.max(clean.width, clean.height);
  const [across, along] = [clean.width / longest, clean.height / longest];
  const settings = is_standing && parameters.lock_depth ? { ...parameters, image_depth_studs: Math.max(1, Math.round(parameters.max_depth_mm / stud_pitch_mm)) } : parameters;
  return {
    proportions: is_standing ? [across, 0, along] : [across, along, 0],
    build: ([width, depth, height]) => {
      const columns = Math.max(1, Math.round(width / stud_pitch_mm - 0.49));
      const rows = is_standing ? Math.round(height / plate_height_mm) : Math.round(depth / stud_pitch_mm);
      const grid = image_to_grid(clean, columns, rows, settings, matcher);
      const notes = !is_standing && parameters.lock_height ? ["A flat picture has a set thickness, so the height lock has no effect."] : [];
      const changes = recolour([grid], parameters);
      return prepare_grid(grid, parameters, vertical_step, !is_standing, notes, changes);
    },
  };
}

/** Give painted triangles the nearest colour that the palette and the piece style allow. */
function allow_paint(scene: SceneGeometry, matcher: ColourMatcher): { scene: SceneGeometry; painted: number[]; notes: string[] } {
  const chosen = [...new Set(scene.paint)].filter((colour) => colour >= 0);
  if (chosen.length === 0) return { scene, painted: [], notes: [] };
  const table = new Map(chosen.map((colour) => [colour, matcher.allowed.includes(colour) ? colour : matcher.match(...colours[colour].rgb)]));
  const changes = [...table].filter(([colour, used]) => colour !== used).map(([colour, used]) => `${colours[colour].name} became ${colours[used].name}`);
  return {
    scene: { ...scene, paint: scene.paint!.map((colour) => table.get(colour) ?? colour) },
    painted: [...new Set(table.values())],
    notes: changes.length > 0 ? [`The palette or the piece style does not have every chosen color: ${changes.join(", ")}.`] : [],
  };
}

function make_scene_shape(source: SceneGeometry, parameters: DesignParameters, vertical_step: number): SourceShape {
  const allowed = allowed_colours(parameters);
  const matcher = new ColourMatcher(allowed);
  if (parameters.use_special && vertical_step === 1 && parameters.colour_mode === "full") source = match_glazing(source);
  const { scene, painted, notes: paint_notes } = allow_paint(source, matcher);
  const bounds = scene_bounds(scene);
  const lid = parameters.removable_lids && vertical_step === 1 && !parameters.joints.length ? lid_body(scene) : undefined;
  const halves = lid === undefined ? undefined : split_lid(scene, lid);
  const chassis = !halves && parameters.use_wheels && vertical_step === 1 && !parameters.joints.length && parameters.base_plate !== "always"
    ? detect_wheels(scene, bounds) : undefined;
  const longest = Math.max(...bounds.size);
  if (!(longest > 0)) throw new Error("The model has no surface.");
  const base_colour = allowed.includes(parameters.base_colour) ? parameters.base_colour : matcher.match(...colours[parameters.base_colour].rgb);
  return {
    proportions: bounds.size.map((length) => Math.max(length / longest, 1e-6)),
    build: (extents_mm) => {
      const is_too_heavy = parameters.joints.length > 0 && Math.max(...extents_mm) > largest_moving_mm + 1;
      const { definitions, scenes, notes: joint_notes } = split_scene(scene, is_too_heavy ? { ...parameters, joints: [] } : parameters);
      if (is_too_heavy) joint_notes.push("Moving joints work up to 24 inches. In a larger model, one pin cannot carry the parts, so this model is rigid.");
      // The finished bounds already round to whole studs and plates. Fit the
      // source to those same bounds so subcell offsets don't clip either side.
      const scales = extents_mm.map((extent, axis) => {
        if (!bounds.size[axis]) return 1;
        const pitch = axis === 2 ? plate_height_mm * vertical_step : stud_pitch_mm;
        const fitted = extent < pitch ? extent : Math.round(extent / pitch) * pitch;
        return fitted / bounds.size[axis];
      }) as [number, number, number];
      const notes = [...joint_notes, ...paint_notes];
      if (scene.lid_id !== undefined && parameters.removable_lids && lid === undefined) {
        notes.push("This cover could not be seated. Check the up axis, choose a lid above a matching body, enable plates and turn off moving joints.");
      }
      const sample = (s: SceneGeometry) => voxelize(s, bounds, scales, parameters.piece_style, matcher, base_colour);
      if (chassis) {
        const plan = wheel_plan(chassis, bounds, scales, parameters);
        if (plan) {
          const { grid } = sample(chassis.scene);
          const changes = recolour([grid], parameters, painted);
          const fit = fit_wheels(grid, plan, parameters, notes, changes.apply);
          if (fit) return { ...fit, notes, changes };
        }
        notes.push("A matched wheel set could not fit the scale, spacing or protected details. The wheels use the source shape.");
      }
      if (halves) {
        const pair = halves.map(s => sample(s).grid);
        const changes = recolour(pair, parameters, painted);
        const fit = fit_lid(pair[0], pair[1], parameters, notes, changes.apply(base_plate_colour));
        if (fit) return { ...fit, changes, notes };
        notes.push("The lift-off rim needs more room at this size. The body and lid are joined.");
      }
      const results = scenes.map(sample);
      const grids = results.map(({ grid }) => grid);
      if (vertical_step === 1 && scene.body_names?.some(name => /\blid\b/i.test(name)) && lid === undefined && !parameters.joints.length) {
        const first = grids[0].cells.find(c => c >= 0);
        if (first !== undefined && scene.body_ids?.every(id => !/\blid\b/i.test(scene.body_names![id]))) mend_floor(grids[0], first);
      }
      const changes = recolour(grids, parameters, painted);
      if (definitions.length === 0) return prepare_grid(grids[0], parameters, vertical_step, false, notes, changes);
      const to_cells = (value: number, axis: number) => ((value - bounds.min[axis]) * scales[axis]) / (axis < 2 ? stud_pitch_mm : plate_height_mm) + results[0].offset[axis];
      const groups = scenes.map((group_scene, group) => {
        const { min, size } = scene_bounds(group_scene);
        const corner = (share: number) => [0, 1, 2].map((axis) => to_cells(min[axis] + share * size[axis], axis)) as [number, number, number];
        return { grid: grids[group], box: { low: corner(0), high: corner(1) } };
      });
      const rig = build_rig(groups, definitions.map(({ name, kind, axis, parent, centre }) => ({
        name, kind, axis, parent: parent + 1,
        centre: [centre?.x, centre?.y, centre?.z].map((value, at) => (value === undefined ? undefined : to_cells(value, at))),
      })));
      return prepare_rig(rig, parameters, notes, changes);
    },
  };
}

/** One scene per rigid group. Group 0 holds every body without a joint. */
function split_scene(scene: SceneGeometry, parameters: DesignParameters): { definitions: JointDefinition[]; scenes: SceneGeometry[]; notes: string[] } {
  const { body_ids } = scene;
  if (!body_ids || parameters.joints.length === 0) return { definitions: [], scenes: [scene], notes: [] };
  if (parameters.piece_style === "bricks") return { definitions: [], scenes: [scene], notes: ["Moving joints need plates, so the bricks-only model is rigid."] };
  // A joint without bodies cannot move. The joints that it carries move to its parent.
  const group_of_body = new Map<number, number>();
  parameters.joints.forEach(({ bodies }, index) => bodies.forEach((body) => group_of_body.set(body, index + 1)));
  const triangles: number[][] = Array.from({ length: parameters.joints.length + 1 }, () => []);
  body_ids.forEach((body, triangle) => triangles[group_of_body.get(body) ?? 0].push(triangle));
  if (triangles[0].length === 0) throw new Error("Every body moves. Leave at least one body fixed.");
  const kept = parameters.joints.map((_, index) => index).filter((index) => triangles[index + 1].length > 0);
  const find_parent = (index: number): number => (index < 0 || kept.includes(index) ? index : find_parent(parameters.joints[index].parent));
  const definitions = kept.map((index) => ({ ...parameters.joints[index], parent: kept.indexOf(find_parent(parameters.joints[index].parent)) }));
  definitions.forEach(({ parent }, index) => {
    if (parent >= index) throw new Error("A joint must come after the joint that carries it.");
  });
  return { definitions, scenes: [triangles[0], ...kept.map((index) => triangles[index + 1])].map((list) => pick_triangles(scene, list)), notes: [] };
}

/** Changes from the design colours to the colours that a person chose. */
interface ColourChanges {
  sources: number[];
  apply: (colour: number) => number;
  painted?: number[];
}

/** Reduce the palette, then swap the colours that a person changed. */
function recolour(grids: VoxelGrid[], parameters: DesignParameters, painted: number[] = []): ColourChanges {
  if (parameters.colour_mode === "reduced") {
    const counts = new Map<number, number>();
    for (const { cells } of grids) for (const [colour, count] of count_colours(cells)) counts.set(colour, (counts.get(colour) ?? 0) + count);
    const palette = choose_reduced_palette(counts, parameters.colour_count, painted);
    for (const { cells } of grids) apply_palette(cells, palette);
  }
  const swaps = new Map(parameters.colour_swaps);
  const apply = (colour: number) => swaps.get(colour) ?? colour;
  const sources = new Set<number>();
  for (const { cells } of grids) {
    for (let index = 0; index < cells.length; index++) {
      if (cells[index] < 0) continue;
      sources.add(cells[index]);
      cells[index] = apply(cells[index]);
    }
  }
  return { sources: [...sources], apply, painted };
}

/** First and last filled cell of all the groups on each axis. */
function content_range({ groups, fixed }: PreparedGrid): { low: number[]; high: number[] } {
  const ranges = groups.map(({ grid }) => filled_range(grid));
  const pitch = [stud_pitch_mm,stud_pitch_mm,plate_height_mm];
  for (const { piece } of fixed) if (equipment(piece.part)) {
    const { low, high } = hardware_bounds(piece);
    ranges.push({ low: low.map((v,i) => Math.floor(v / pitch[i] + 1e-6)), high: high.map((v,i) => Math.ceil(v / pitch[i] - 1e-6)-1) });
  }
  return {
    low: [0, 1, 2].map((axis) => Math.min(...ranges.map(({ low }) => low[axis]))),
    high: [0, 1, 2].map((axis) => Math.max(...ranges.map(({ high }) => high[axis]))),
  };
}

/** Outer size in cells. */
function content_size(prepared: PreparedGrid): number[] {
  const { low, high } = content_range(prepared);
  return low.map((value, axis) => high[axis] - value + 1);
}

/** Keep extra support pieces inside the locked size. */
function protect_locked_edges(prepared: PreparedGrid, locked: boolean[]): PreparedGrid {
  const { low, high } = content_range(prepared);
  const is_outside = (value: number, axis: number) => locked[axis] && (value < low[axis] || value > high[axis]);
  const groups = prepared.groups.map(({ grid, reserved }) => {
    const edges = reserved ? reserved.slice() : new Uint8Array(grid.cells.length);
    for (let z = 0; z < grid.nz; z++) {
      for (let y = 0; y < grid.ny; y++) {
        const row = grid.nx * (y + grid.ny * z);
        if (is_outside(z, 2) || is_outside(y, 1)) edges.fill(1, row, row + grid.nx);
        else for (let x = 0; x < grid.nx; x++) if (is_outside(x, 0)) edges[row + x] = 1;
      }
    }
    return { grid, reserved: edges };
  });
  return { ...prepared, groups };
}

function prepare_grid(raw: VoxelGrid, parameters: DesignParameters, vertical_step: number, is_flat: boolean, notes: string[], changes: ColourChanges): PreparedGrid {
  let grid = trim_grid(raw, vertical_step);
  const allow_base = !is_flat && parameters.base_plate !== "never";
  const { bridged, dropped, needs_base } = join_loose_bodies(grid, vertical_step, allow_base);
  if (bridged > 0) notes.push(`${bridged} separate ${bridged === 1 ? "body" : "bodies"} did not touch the model. The app added bridges.`);
  if (dropped > 0) notes.push(`${dropped} small or distant ${dropped === 1 ? "part" : "parts"} of the shape could not connect and ${dropped === 1 ? "was" : "were"} left out.`);
  grid = trim_grid(grid, vertical_step);
  const strong = parameters.stability === "strong";
  if (parameters.hollow && !is_flat) hollow_out(grid, parameters.shell_studs + (strong ? 1 : 0), parameters.reinforce || strong);

  let band_origin = 0;
  let base_plates = 0;
  let base_area = allow_base ? base_rectangle(grid, needs_base || parameters.base_plate === "always") : undefined;
  const thickness = parameters.piece_style === "bricks" ? 6 : 2;
  if (parameters.use_tiles && !is_flat) {
    // Tiles must not make a locked height larger.
    const locked_height = Math.round(parameters.max_height_mm / plate_height_mm) - (base_area ? thickness : 0);
    grid = add_tile_layer(grid, parameters.lock_height ? locked_height - 1 : undefined);
  }
  if (base_area) {
    base_area = limit_base(base_area, grid, parameters);
    grid = add_base(grid, base_area, thickness, changes.apply(base_plate_colour));
    band_origin = thickness % 3;
    base_plates = thickness;
    if (needs_base) notes.push("A shared base holds the separate bodies in their original positions.");
    else if (parameters.base_plate === "auto") notes.push("The shape could tip over, so the app added a base.");
  } else if (is_flat) {
    band_origin = parameters.piece_style === "bricks" ? 0 : 2;
  }
  // Margins leave space for side tiles and for extra support pieces.
  return {
    groups: [{ grid: resize_grid(grid, grid.nx + 2, grid.ny + 2, grid.nz + 3, 1, 1, 0) }],
    fixed: [], joints: [], band_origin, base_plates, notes, changes,
  };
}

/** A base must not be larger than a locked dimension. */
function limit_base(area: Rectangle, grid: VoxelGrid, { lock_width, lock_depth }: DesignParameters): Rectangle {
  return {
    min_x: lock_width ? Math.max(0, area.min_x) : area.min_x,
    max_x: lock_width ? Math.min(grid.nx - 1, area.max_x) : area.max_x,
    min_y: lock_depth ? Math.max(0, area.min_y) : area.min_y,
    max_y: lock_depth ? Math.min(grid.ny - 1, area.max_y) : area.max_y,
  };
}

/** Hollow the groups of a moving model and add a base when it can tip over in any position. */
function prepare_rig(rig: RiggedGrid, parameters: DesignParameters, notes: string[], changes: ColourChanges): PreparedGrid {
  const strong = parameters.stability === "strong";
  let { grids, reserved, fixed, joints } = rig;
  notes.push(...rig.notes);
  if (parameters.use_tiles || parameters.use_side_studs) notes.push("Smooth and sideways tiles are off, because they can block the moving joints.");
  if (parameters.hollow) {
    grids.forEach((grid, group) => {
      const full = grid.cells.slice();
      hollow_out(grid, parameters.shell_studs + (strong ? 1 : 0), parameters.reinforce || strong);
      reserved[group].forEach((mark, cell) => {
        if (mark === 2) grid.cells[cell] = full[cell];
      });
    });
  }
  let band_origin = 0;
  let base_plates = 0;
  const area = parameters.base_plate === "never" ? undefined : rig_base_rectangle(grids, joints, parameters.base_plate === "always");
  if (area) {
    const [fixed_grid] = grids;
    const { nx, ny, nz } = fixed_grid;
    const limited = limit_base(area, fixed_grid, { ...parameters, lock_width: false, lock_depth: false });
    const thickness = 2;
    const [shift_x, shift_y] = [-Math.min(0, limited.min_x), -Math.min(0, limited.min_y)];
    const with_base = add_base(fixed_grid, limited, thickness, changes.apply(base_plate_colour));
    grids = grids.map((grid, group) => (group === 0 ? with_base : resize_grid(grid, with_base.nx, with_base.ny, with_base.nz, shift_x, shift_y, thickness)));
    reserved = reserved.map((marks, group) => {
      const result = new Uint8Array(with_base.cells.length).fill(group > 0 ? 1 : 0);
      for (let index = 0; index < marks.length; index++) {
        const x = index % nx;
        const y = Math.floor(index / nx) % ny;
        const z = Math.floor(index / (nx * ny));
        if (z < nz) result[x + shift_x + with_base.nx * (y + shift_y + with_base.ny * (z + thickness))] = marks[index];
      }
      return result;
    });
    fixed = fixed.map((item) => ({ ...item, piece: { ...item.piece, x: item.piece.x + shift_x, y: item.piece.y + shift_y, z: item.piece.z + thickness } }));
    joints = joints.map((joint) => ({ ...joint, centre_mm: [joint.centre_mm[0] + shift_x * stud_pitch_mm, joint.centre_mm[1] + shift_y * stud_pitch_mm, joint.centre_mm[2] + thickness * plate_height_mm] }));
    band_origin = base_plates = thickness;
    if (parameters.base_plate === "auto") notes.push("The model could tip over when it moves, so the app added a base.");
  }
  return { groups: grids.map((grid, group) => ({ grid, reserved: reserved[group] })), fixed, joints, band_origin, base_plates, notes, changes };
}

/** A base that holds the centre of mass inside its edges in every position, or undefined when none is necessary. */
function rig_base_rectangle(grids: VoxelGrid[], joints: ModelJoint[], always: boolean): Rectangle | undefined {
  const [{ nx, ny }] = grids;
  const { contact } = ground_contact(grids[0]);
  const loads = grids.map(({ cells }, group) => {
    const load = { group, mass: 0, x: 0, y: 0, z: 0 };
    for (let index = 0; index < cells.length; index++) {
      if (cells[index] === empty_cell) continue;
      load.mass++;
      load.x += ((index % nx) + 0.5) * stud_pitch_mm;
      load.y += ((Math.floor(index / nx) % ny) + 0.5) * stud_pitch_mm;
      load.z += (Math.floor(index / (nx * ny)) + 0.5) * plate_height_mm;
    }
    return load;
  });
  const centres = mass_centres(loads, joints).map(([x, y]) => [x / stud_pitch_mm, y / stud_pitch_mm]);
  const wanted = 1.5;
  const [low_x, high_x, low_y, high_y] = [
    Math.min(...centres.map(([x]) => x)), Math.max(...centres.map(([x]) => x)), Math.min(...centres.map(([, y]) => y)), Math.max(...centres.map(([, y]) => y)),
  ];
  const is_safe = low_x - contact.min_x >= wanted && contact.max_x + 1 - high_x >= wanted && low_y - contact.min_y >= wanted && contact.max_y + 1 - high_y >= wanted;
  if (is_safe && !always) return undefined;
  return {
    min_x: Math.min(contact.min_x - 1, Math.floor(low_x - wanted - 1)), max_x: Math.max(contact.max_x + 1, Math.ceil(high_x + wanted)),
    min_y: Math.min(contact.min_y - 1, Math.floor(low_y - wanted - 1)), max_y: Math.max(contact.max_y + 1, Math.ceil(high_y + wanted)),
  };
}

/** Area for the base, or undefined when the model stands safely without one. */
function base_rectangle(grid: VoxelGrid, always: boolean): Rectangle | undefined {
  const { centre_x, centre_y, contact } = ground_contact(grid);
  const wanted = Math.max(0.5, (0.05 * grid.nz * plate_height_mm) / stud_pitch_mm);
  const margin = Math.min(centre_x - contact.min_x, contact.max_x + 1 - centre_x, centre_y - contact.min_y, contact.max_y + 1 - centre_y);
  if (!always && margin >= wanted) return undefined;
  const reach = Math.max(2, Math.ceil(2 * wanted));
  return {
    min_x: Math.min(contact.min_x - 1, Math.floor(centre_x) - reach),
    max_x: Math.max(contact.max_x + 1, Math.floor(centre_x) + reach),
    min_y: Math.min(contact.min_y - 1, Math.floor(centre_y) - reach),
    max_y: Math.max(contact.max_y + 1, Math.floor(centre_y) + reach),
  };
}

function layout_options(parameters: DesignParameters, { band_origin, base_plates, changes }: PreparedGrid): LayoutOptions {
  return {
    style: parameters.piece_style,
    use_special: parameters.use_special && parameters.piece_style !== "bricks",
    use_slopes: parameters.use_slopes,
    use_tiles: parameters.use_tiles,
    use_side_studs: parameters.use_side_studs && parameters.piece_style !== "bricks",
    common_only: parameters.colour_mode === "common",
    filler_colour: changes.apply(filler_colour),
    band_origin,
    base_plates,
  };
}

/** Find the size that meets the piece target or the cost limit. Uses a quick layout without repairs. */
function search_size(build_grid: GridBuilder, parameters: DesignParameters, on_progress: ProgressCallback): number {
  const is_cost = parameters.sizing === "cost";
  const target = Math.max(1, is_cost ? parameters.max_cost : parameters.target_pieces);
  const measure = (size: number) => {
    const prepared = build_grid(size);
    const pieces = prepared.fixed.filter(({ takes_cells }) => !takes_cells).map(({ piece }) => piece);
    prepared.groups.forEach((_, group) => {
      const { layout } = start_layout(prepared, group, parameters);
      // Compare different brick arrangements at the same scale.
      layout.fill_all(make_random(default_parameters.seed));
      pieces.push(...layout.pieces.filter((piece) => piece !== null));
    });
    return is_cost ? bom_cost(make_bom(pieces)) : pieces.length;
  };
  let size = 16;
  let best_size = size;
  let best_error = Infinity;
  // The largest size below the target and the smallest size above it.
  let below: [number, number] | undefined;
  let above: [number, number] | undefined;
  const rounds = 9;
  for (let round = 0; round < rounds; round++) {
    on_progress("Finding the right size", 0.05 + (0.3 * round) / rounds);
    const value = measure(size);
    const ratio = value / target;
    // For a cost limit, an overrun is much worse than an underrun.
    const error = Math.abs(Math.log(ratio)) * (is_cost && ratio > 1 ? 10 : 1);
    if (error < best_error) {
      best_error = error;
      best_size = size;
    }
    if (error < 0.02) break;
    if (ratio < 1 && (!below || size > below[0])) below = [size, ratio];
    if (ratio >= 1 && (!above || size < above[0])) above = [size, ratio];
    let next = size * ratio ** (-1 / 2.3);
    if (below && above) {
      const share = -Math.log(below[1]) / (Math.log(above[1]) - Math.log(below[1]));
      next = below[0] * (above[0] / below[0]) ** Math.min(0.85, Math.max(0.15, share));
    }
    next = Math.min(largest_size_studs, Math.max(smallest_size_studs, next));
    if (Math.abs(next - size) < 0.05) break;
    size = next;
  }
  return best_size;
}

interface Candidate {
  result: GenerationResult;
  removed_pieces: number;
}

function better_layout(candidate: Candidate, best: Candidate, parameters: DesignParameters): boolean {
  const current = candidate.result.stability;
  const prior = best.result.stability;
  if (current.connected !== prior.connected) return current.connected;
  if (candidate.removed_pieces !== best.removed_pieces) return candidate.removed_pieces < best.removed_pieces;
  if (current.score !== prior.score) return current.score > prior.score;
  if (current.weak_joints.length !== prior.weak_joints.length) return current.weak_joints.length < prior.weak_joints.length;
  if (parameters.use_inventory && parameters.inventory.length) {
    const purchase = (choice: Candidate) => purchase_list(choice.result.bom, parameters.inventory).cost;
    const delta = purchase(candidate) - purchase(best);
    if (Math.abs(delta) > 1e-6) return delta < 0;
  }
  return current.piece_count < prior.piece_count;
}

function build_model(prepared: PreparedGrid, parameters: DesignParameters, on_progress: ProgressCallback): GenerationResult {
  const attempts = parameters.stability === "strong" || (parameters.use_inventory && parameters.inventory.length) ? 3 : 1;
  // A layout can appear connected only because a detail was removed. Try
  // another bond pattern before accepting lost pieces or overloaded joints.
  let best: Candidate | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt >= attempts && best?.result.stability.connected && !best.removed_pieces) {
      if (attempt >= 3 || !best.result.stability.weak_joints.length) break;
    }
    const report = (stage: string, fraction: number) => {
      if (attempt < attempts) on_progress(stage, 0.4 + 0.55 * (attempt + fraction) / attempts);
      else on_progress("Trying another brick layout", 0.95);
    };
    const candidate = build_once(prepared, parameters, parameters.seed + 1000 * attempt, report);
    if (!best || better_layout(candidate, best, parameters)) best = candidate;
  }
  const result = best!.result;
  if (!result.stability.weak_joints.length) return result;
  on_progress("Checking overhangs", 0.96);
  const { model, stability, cost } = result;
  const plan = brace_overhangs({ model, stability, cost, links: build_joints(model) }, parameters);
  if (plan.model === model) return result;
  const bom = make_bom(plan.model.pieces);
  // Unchanged pieces keep their object identities even when IDs shift.
  const original = new Set(model.pieces);
  const repaired_pieces = plan.model.pieces.flatMap((p, id) => original.has(p) || p.mounted_on >= 0 ? [] : [id]);
  const cleared = stability.weak_joints.length - plan.stability.weak_joints.length;
  const note = `Rearranging same-color pieces resolved ${cleared} high-load ${cleared === 1 ? "warning" : "warnings"}.`;
  return {
    ...result, model: plan.model, repaired_pieces, stability: plan.stability, bom, cost: bom_cost(bom),
    root: plan_steps(plan.model, plan.links, parameters.pieces_per_step),
    palette: make_palette(plan.model, prepared.changes), notes: [...result.notes, note],
  };
}

/** A layout for one group that already holds its joint parts. */
function start_layout(prepared: PreparedGrid, group: number, parameters: DesignParameters): { layout: Layout; fixed_ids: Map<number, number> } {
  const { grid, reserved } = prepared.groups[group];
  const layout = new Layout({ ...grid, cells: grid.cells.slice() }, layout_options(parameters, prepared), reserved);
  /** Layout id of each fixed piece. */
  const fixed_ids = new Map<number, number>();
  prepared.fixed.forEach(({ piece, takes_cells }, index) => {
    if (piece.group !== group || !takes_cells) return;
    const id = layout.add({ ...piece });
    layout.locked.add(id);
    fixed_ids.set(index, id);
  });
  return { layout, fixed_ids };
}

function build_once(prepared: PreparedGrid, parameters: DesignParameters, seed: number, on_progress: ProgressCallback): Candidate {
  const random = make_random(seed);
  const notes = [...prepared.notes];
  let [added_supports, removed_pieces] = [0, 0];
  const pieces: Piece[] = [];
  /** Final id of each fixed piece. */
  const final_ids = new Map<number, number>();
  const group_count = prepared.groups.length;
  for (let group = 0; group < group_count; group++) {
    const report = (stage: string, fraction: number) => on_progress(stage, (0.8 * (group + fraction)) / group_count);
    const { layout, fixed_ids } = start_layout(prepared, group, parameters);
    report("Placing bricks", 0);
    layout.fill_all(random);
    report("Locking bricks together", 0.2);
    const effort = Math.max(1, layout.pieces.length);
    const repair = repair_connections(layout, random, 4000);
    added_supports += repair.added_supports;
    removed_pieces += repair.removed_pieces;
    report("Removing extra pieces", 0.6);
    if (repair.joined) {
      reduce_pieces(layout, random, Math.min(3 * effort, Math.max(1500, Math.min(30000, Math.ceil(effort / 2)))), (fraction) => report("Removing extra pieces", 0.6 + 0.4 * fraction));
      if ((group_count === 1 || prepared.lid_at && group === 0) && !prepared.joints.length) reinforce_weak_joints(layout, random);
    }
    if (layout.options.use_special && !prepared.joints.length) finish_surfaces(layout);
    const new_ids = new Map<number, number>();
    layout.pieces.forEach((piece, id) => {
      if (piece) new_ids.set(id, pieces.length + new_ids.size);
    });
    for (const piece of layout.pieces) if (piece) pieces.push({
      ...piece, group: prepared.lid_at ? 0 : group, ...(prepared.lid_at && group === 1 ? { section: "lid" as const } : {}),
      mounted_on: piece.mounted_on >= 0 ? new_ids.get(piece.mounted_on)! : -1,
    });
    for (const [index, id] of fixed_ids) final_ids.set(index, new_ids.get(id)!);
  }
  prepared.fixed.forEach(({ piece, takes_cells }, index) => {
    if (takes_cells) return;
    final_ids.set(index, pieces.length);
    pieces.push({ ...piece, mounted_on: final_ids.get(piece.mounted_on)! });
  });
  if (added_supports > 0) notes.push(`${added_supports} support ${added_supports === 1 ? "piece was" : "pieces were"} added to join weak areas.`);
  if (removed_pieces > 0) notes.push(`${removed_pieces} loose ${removed_pieces === 1 ? "piece was" : "pieces were"} removed because nothing could hold ${removed_pieces === 1 ? "it" : "them"}.`);

  const model = compact(pieces, prepared.joints.map((joint) => ({ ...joint, link: joint.link.map((id) => final_ids.get(id) ?? -1) as [number, number] })));
  for (const joint of model.joints) {
    // The keel of a slide is the lowest piece of its group.
    if (joint.link[1] >= 0) continue;
    joint.link[1] = model.pieces.reduce((lowest, piece, id) => (piece.group === joint.child && (lowest < 0 || piece.z < model.pieces[lowest].z) ? id : lowest), -1);
  }
  on_progress("Testing the joints", 0.8);
  test_joints(model, notes);
  on_progress("Checking stability", 0.85);
  const links = build_joints(model);
  const stability = analyse_stability(model, links);
  if (!stability.connected) notes.push("Some groups of pieces do not hold to the rest. Increase the size, or turn on plates.");
  if (model.joints.length > 0 && stability.balance_margin_mm < 0) notes.push("The model can fall over in some positions. Add a base.");
  on_progress("Planning the building steps", 0.9);
  const root = plan_steps(model, links, parameters.pieces_per_step);
  const bom = make_bom(model.pieces);
  // Judge the actual pieces, including hardware and a separately fitted lid.
  // A paint can survive sampling and still be lost during support or part fitting.
  const used = new Set(model.pieces.map(p => p.colour));
  const lost = prepared.changes.painted?.filter(c => !used.has(prepared.changes.apply(c))).map(c => colours[c].name);
  if (lost?.length) notes.push(`Missing surface colors include ${lost.join(", ")}. Try protecting those faces, increasing the size or changing the part or palette limits.`);
  const result = {
    model, root, bom, stability, cost: bom_cost(bom), notes,
    size_mm: outer_size(model),
    palette: make_palette(model, prepared.changes),
  };
  return { result, removed_pieces };
}

/** The design colours that a person can change, with the most used one first. */
function make_palette({ pieces }: BrickModel, { sources, apply }: ColourChanges): PaletteEntry[] {
  const counts = new Map<number, number>();
  for (const { colour } of pieces) counts.set(colour, (counts.get(colour) ?? 0) + 1);
  return [...new Set([...sources, filler_colour, base_plate_colour])]
    .map((source) => ({ source, colour: apply(source), pieces: counts.get(apply(source)) ?? 0 }))
    .filter((entry) => entry.pieces > 0)
    .sort((first, second) => second.pieces - first.pieces || first.source - second.source);
}

/** Move the model to the origin. */
function compact(pieces: Piece[], joints: ModelJoint[]): BrickModel {
  const low = (key: "x" | "y" | "z") => pieces.reduce((least, piece) => Math.min(least, piece[key]), Infinity);
  const pitch = [stud_pitch_mm, stud_pitch_mm, plate_height_mm];
  const origin = [low("x"), low("y"), low("z")];
  const end = [0, 0, 0];
  for (const p of pieces) if (equipment(p.part)) {
    const bounds = hardware_bounds(p);
    for (let i=0; i<3; i++) {
      origin[i] = Math.min(origin[i], Math.floor(bounds.low[i]/pitch[i] + 1e-6));
      end[i] = Math.max(end[i], Math.ceil(bounds.high[i]/pitch[i] - 1e-6));
    }
  }
  const [min_x, min_y, min_z] = origin;
  let [nx, ny, nz] = [0, 0, 0];
  for (const piece of pieces) {
    piece.x -= min_x;
    piece.y -= min_y;
    piece.z -= min_z;
    nx = Math.max(nx, piece.x + piece.size_x);
    ny = Math.max(ny, piece.y + piece.size_y);
    nz = Math.max(nz, piece.z + piece.size_z);
  }
  for (const joint of joints) joint.centre_mm = [joint.centre_mm[0] - min_x * stud_pitch_mm, joint.centre_mm[1] - min_y * stud_pitch_mm, joint.centre_mm[2] - min_z * plate_height_mm];
  nx = Math.max(nx, end[0]-min_x);
  ny = Math.max(ny, end[1]-min_y);
  nz = Math.max(nz, end[2]-min_z);
  return { nx, ny, nz, pieces, joints };
}

/** Outer size in millimetres. A side tile is one plate thick, not one stud. */
function outer_size({ pieces, nz }: BrickModel): [number, number, number] {
  const range = (axis: "x" | "y", size: "size_x" | "size_y", facings: [number, number]) => {
    let [low, high] = [Infinity, -Infinity];
    for (const piece of pieces) {
      let start = piece[axis] * stud_pitch_mm;
      let end = start + piece[size] * stud_pitch_mm;
      if (equipment(piece.part)) {
        const bounds = hardware_bounds(piece);
        start = bounds.low[facings[0]];
        end = bounds.high[facings[0]];
      } else {
        if (piece.mounted_on >= 0 && piece.facing === facings[0]) end = start + plate_height_mm;
        if (piece.mounted_on >= 0 && piece.facing === facings[1]) start = end - plate_height_mm;
      }
      low = Math.min(low, start);
      high = Math.max(high, end);
    }
    return high - low;
  };
  return [range("x", "size_x", [0, 2]), range("y", "size_y", [1, 3]), nz * plate_height_mm];
}
