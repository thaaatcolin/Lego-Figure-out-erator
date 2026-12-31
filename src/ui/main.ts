import { strToU8, zipSync } from "fflate";
import { colours, parts } from "../core/catalog";
import { find_components, list_components, surface_area, without_components } from "../core/components";
import { lid_body } from "../core/lids";
import { bricklink_xml, full_csv, ldraw_file, pick_a_brick_csv, rebrickable_csv } from "../core/exports";
import { default_parameters } from "../core/generate";
import { parse_inventory, purchase_list } from "../core/inventory";
import { sample_duck, sample_heart, sample_house } from "../core/samples";
import { active_joints } from "../core/rigs";
import { decode_project, encode_project } from "../input/project";
import type { BrickEdits, OpenedFile, Project } from "../input/project";
import { envelope_mm, stud_pitch_mm } from "../core/types";
import type { DesignParameters, GenerationResult, SceneGeometry, Source } from "../core/types";
import { scene_bounds } from "../core/voxelize";
import type { EngineReply, EngineRequest } from "../engine.worker";
import { extension_of, image_extensions, load_image, load_model, orient_joints, orient_scene } from "../input/load_model";
import type { UpAxis } from "../input/load_model";
import { example_settings, read_example, set_base_colours } from "../input/load_example";
import { attach_text, make_book, make_build_order, make_pages, shown_pieces } from "./book";
import type { BookPage, BuildOrder } from "./book";
import { BricksPanel } from "./bricks_panel";
import { ComponentsPanel } from "./components_panel";
import { setup_library } from "./library";
import { Comparison } from "./comparison";
import type { ComparisonBuild } from "./comparison";
import { JointsPanel } from "./joints_panel";
import { MotionPanel } from "./motion_panel";
import { setup_mobile } from "./mobile";
import { PaintPanel } from "./paint_panel";
import { PalettePanel } from "./palette_panel";
import { save_file } from "./save_file";
import { TimelapsePanel } from "./timelapse_panel";
import { overview_direction, overview_for_size, PictureMaker, step_direction, Viewer } from "./viewer";

const settings_key = "figure-out-erato-settings";
/** Rough surface in square millimetres that one piece covers. The real value goes from 70 to 230. */
const area_per_piece = 130;
const large_build_pieces = 10_000;
/** Rough speed of the engine for large builds. */
const pieces_per_second = 2000;

function element<Type extends HTMLElement>(id: string): Type {
  return document.getElementById(id) as Type;
}

const view_names = ["source", "model", "compare", "steps", "film", "parts"] as const;
type ViewName = (typeof view_names)[number];

const millimetres_per_unit: Record<string, number> = { mm: 1, in: 25.4, studs: stud_pitch_mm };
const number_fields = ["target_pieces", "max_cost", "colour_count", "shell_studs", "image_depth_studs", "pieces_per_step"] as const;
const check_fields = ["use_slopes", "use_special", "use_wheels", "removable_lids", "use_inventory", "use_tiles", "use_side_studs", "reinforce", "remove_background", "dither", "lock_width", "lock_depth", "lock_height", "keep_proportions"] as const;
const choice_fields = ["sizing", "piece_style", "colour_mode", "stability", "image_mode"] as const;
/** Settings that belong to one design, so the browser does not keep them. */
const design_settings: (keyof DesignParameters)[] = ["colour_swaps", "inventory", "joints", "preferred_tyre", "lock_width", "lock_depth", "lock_height"];
const locks = [
  { lock: "lock_width", size: "max_width_mm", input: "max_width", name: "width" },
  { lock: "lock_depth", size: "max_depth_mm", input: "max_depth", name: "depth" },
  { lock: "lock_height", size: "max_height_mm", input: "max_height", name: "height" },
] as const;
/** The examples travel as text inside a script, because some hosts do not serve .bin files. */
const model_examples: Record<string, { load: () => Promise<{ default: string }>; name: string; up: UpAxis; detail: number; suggested?: readonly string[] }> = {
  cybertruck: { load: () => import("../examples/cybertruck.bin?inline"), ...example_settings.cybertruck },
  airstream: { load: () => import("../examples/airstream.bin?inline"), ...example_settings.airstream },
  waverunner: { load: () => import("../examples/waverunner.bin?inline"), ...example_settings.waverunner },
  cobot: { load: () => import("../examples/cobot.bin?inline"), ...example_settings.cobot },
  cooler: { load: () => import("../examples/cooler.bin?inline"), ...example_settings.cooler },
  box: { load: () => import("../examples/box.bin?inline"), ...example_settings.box },
};
const size_fields = { max_width: "max_width_mm", max_depth: "max_depth_mm", max_height: "max_height_mm" } as const;

let parameters: DesignParameters = { ...default_parameters, ...read_settings() };
let opened: OpenedFile | undefined;
let result: GenerationResult | undefined;
let pending_edits: BrickEdits | undefined;
let reopen_view: ViewName | undefined;
let load_id = 0;
let reading_step: AbortController | undefined;
let started = 0, build_seconds = 0;
type Pin = ComparisonBuild & { data: Uint8Array };
let pinned: Pin | undefined;
const comparison = new Comparison();
let pages: BookPage[] = [];
let build_order: BuildOrder = { pieces: [], counts: [] };
let page_index = 0;
let current_view: ViewName = "source";
/** False when a setting changed after the last build. */
let is_current = false;
let is_running = false;
let worker: Worker | undefined;
let should_aim = true;
let mobile: ReturnType<typeof setup_mobile> | undefined;

/** Piece target from before an example that needs more pieces. */
let target_before_example: number | undefined;
let custom_target = false;

const viewer = start_viewer();
let picture_maker: PictureMaker | undefined;

function start_viewer(): Viewer {
  try {
    return new Viewer(element<HTMLCanvasElement>("canvas"));
  } catch (error) {
    show_error("This browser cannot show 3D graphics (WebGL). Turn on hardware acceleration or use a different browser.");
    throw error;
  }
}

function pictures(): PictureMaker {
  if (!picture_maker) {
    picture_maker = new PictureMaker();
    if (result) picture_maker.load(result.model);
  }
  return picture_maker;
}

function read_settings(): Partial<DesignParameters> {
  try {
    const saved = JSON.parse(localStorage.getItem(settings_key) ?? "{}") as Record<string, unknown>;
    // Accept only known settings of the right type.
    return Object.fromEntries(Object.entries(default_parameters).filter(([key, value]) => !design_settings.includes(key as keyof DesignParameters) && typeof saved[key] === typeof value).map(([key]) => [key, saved[key]]));
  } catch {
    return {};
  }
}

function save_settings(): void {
  try {
    localStorage.setItem(settings_key, JSON.stringify({ ...parameters, target_pieces: target_before_example ?? parameters.target_pieces, ...Object.fromEntries(design_settings.map((name) => [name, undefined])) }));
  } catch {
    // Private windows can block storage. The app works without it.
  }
}

// ---------- Controls ----------

function write_controls(): void {
  for (const name of number_fields) element<HTMLInputElement>(name).value = String(parameters[name]);
  for (const name of check_fields) element<HTMLInputElement>(name).checked = parameters[name];
  for (const name of [...choice_fields, "hollow"] as const) {
    const input = document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${parameters[name]}"]`);
    if (input) input.checked = true;
  }
  element<HTMLSelectElement>("base_plate").value = parameters.base_plate;
  element<HTMLSelectElement>("base_colour").value = String(parameters.base_colour);
  element<HTMLSelectElement>("preferred_tyre").value = parameters.preferred_tyre;
  write_sizes();
  if (opened?.type === "scene") element<HTMLSelectElement>("up_axis").value = opened.up;
  update_visibility();
}

function write_sizes(): void {
  const unit = millimetres_per_unit[element<HTMLSelectElement>("unit").value];
  locks.forEach(({ lock, size, input, name }, axis) => {
    const field = element<HTMLInputElement>(input);
    const is_locked = parameters[lock];
    // Without a lock or a limit, the field shows the size of the build.
    const is_limit = parameters.sizing === "size";
    const value = is_locked || is_limit ? parameters[size] : result?.size_mm[axis];
    field.disabled = !is_locked && !is_limit;
    if (document.activeElement !== field) field.value = value === undefined ? "" : String(Math.round((value / unit) * 100) / 100);
    const has_no_effect = name === "height" && opened?.type === "image" && parameters.image_mode !== "standing";
    element<HTMLInputElement>(lock).disabled = has_no_effect;
    element(`${input}_label`).textContent = is_locked || !is_limit ? name[0].toUpperCase() + name.slice(1) : `Max ${name}`;
  });
}

function read_controls(): void {
  for (const name of number_fields) {
    const input = element<HTMLInputElement>(name);
    if (input.value === "" || !Number.isFinite(input.valueAsNumber)) continue;
    parameters[name] = Math.min(Number(input.max), Math.max(Number(input.min), name === "max_cost" ? input.valueAsNumber : Math.round(input.valueAsNumber)));
  }
  for (const name of check_fields) parameters[name] = element<HTMLInputElement>(name).checked;
  const choices = Object.fromEntries(choice_fields.map((name) => [name, document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? parameters[name]]));
  Object.assign(parameters, choices);
  parameters.hollow = document.querySelector<HTMLInputElement>('input[name="hollow"]:checked')?.value !== "false";
  parameters.base_plate = element<HTMLSelectElement>("base_plate").value as DesignParameters["base_plate"];
  parameters.base_colour = Number(element<HTMLSelectElement>("base_colour").value);
  parameters.preferred_tyre = element<HTMLSelectElement>("preferred_tyre").value;
  const unit = millimetres_per_unit[element<HTMLSelectElement>("unit").value];
  for (const [id, name] of Object.entries(size_fields)) {
    const field = element<HTMLInputElement>(id);
    const value = field.valueAsNumber;
    if (value > 0 && !field.disabled) parameters[name] = Math.min(envelope_mm, value * unit);
  }
}

/** Show a control only when its data-show or data-hide condition fits the current choice. */
function update_visibility(): void {
  const holds = (condition: string) => {
    const [name, value] = condition.split("=");
    return String(parameters[name as keyof DesignParameters]) === value;
  };
  document.querySelectorAll<HTMLElement>("[data-show]").forEach((node) => (node.hidden = !holds(node.dataset.show!)));
  document.querySelectorAll<HTMLElement>("[data-hide]").forEach((node) => (node.hidden = holds(node.dataset.hide!)));
  element("proportions_field").hidden = !locks.some(({ lock }) => parameters[lock]);
  element("joints_section").hidden = opened?.type !== "scene" || (opened.scene.body_names?.length ?? 0) < 2;
  element("components_section").hidden = opened?.type !== "scene";
  element("paint_section").hidden = opened?.type !== "scene" || current_view !== "source";
  element("bricks_section").hidden = !result || current_view !== "model";
  element("palette_hint").hidden = result !== undefined;
  element("reset_palette").hidden = parameters.colour_swaps.length === 0;
  element("image_options").hidden = opened?.type !== "image";
  element("scene_options").hidden = opened?.type !== "scene";
  element("base_colour_field").hidden = opened?.type !== "scene" || opened.scene.has_colour;
  element("example_colours").hidden = opened?.type !== "scene" || !opened.suggested;
  element("example_detail").hidden = target_before_example === undefined || parameters.sizing !== "pieces";
  element("example_detail").textContent = `This example starts at a target of ${parameters.target_pieces.toLocaleString("en-US")} pieces for detail. Adjust it under Size and budget.`;
}

function controls_changed(): void {
  read_controls();
  write_sizes();
  update_visibility();
  save_settings();
  mark_changed();
}

/** The build on the screen no longer fits the settings. Only the button starts a new one. */
function mark_changed(): void {
  is_current = false;
  if (is_running) stop_engine();
  draw_generate_bar();
}

function draw_generate_bar(): void {
  const button = element<HTMLButtonElement>("generate");
  button.textContent = reading_step ? "Cancel import" : is_running ? "Stop" : result ? "Generate again" : "Generate the model";
  button.classList.toggle("primary", is_running || !is_current);
  button.disabled = !opened && !reading_step;
  comparison.controls(is_current, is_running || !!reading_step, parameters);
  const notes: string[] = [];
  const painted = bricks_panel.painted.size;
  if (!is_running && painted > 0) notes.push("Rebuilding keeps your brick colors where the same pieces stay in place.");
  element<HTMLButtonElement>("save_project").disabled = !opened || is_running || !!reading_step;
  if (!is_running && result && !is_current) notes.push("The settings changed. Generate again to update the build.");
  if (!is_running && !is_current) {
    const pieces = estimate_pieces();
    if (pieces > large_build_pieces) {
      const digits = 10 ** Math.floor(Math.log10(pieces));
      const minutes = Math.max(1, Math.round(pieces / pieces_per_second / 60));
      notes.push(`This is a very large build, very roughly ${(Math.round(pieces / digits) * digits).toLocaleString("en-US")} pieces. The calculation can take ${minutes} ${minutes === 1 ? "minute" : "minutes"} or more.`);
    }
  }
  element("generate_note").textContent = notes.join(" ");
  mobile?.sync();
}

/** Number of pieces for a source with set dimensions. */
function estimate_pieces(): number {
  if (parameters.sizing === "pieces") return parameters.target_pieces;
  if (parameters.sizing === "cost" || opened?.type !== "scene") return 0;
  const { size, area } = measure_source(opened);
  const limits = [parameters.max_width_mm, parameters.max_depth_mm, parameters.max_height_mm];
  const scale = Math.min(...size.map((length, axis) => (length > 0 ? limits[axis] / length : Infinity)));
  return (area * scale ** 2) / area_per_piece;
}

// ---------- Engine ----------

type OpenedScene = OpenedFile & { type: "scene" };

/** The source in its final direction, without the removed components. */
function used_scene({ scene, up, turns, removed }: OpenedScene): SceneGeometry {
  return orient_scene(without_components(scene, removed), up, turns);
}

let measured: { key: string; scene: SceneGeometry; size: number[]; area: number } | undefined;

function measure_source(file: OpenedScene): { size: number[]; area: number } {
  const key = [file.up, file.turns, ...file.removed].join();
  if (measured?.key !== key || measured.scene !== file.scene) {
    const scene = used_scene(file);
    measured = { key, scene: file.scene, size: scene_bounds(scene).size, area: surface_area(scene) };
  }
  return measured;
}

function make_source(file: OpenedFile): Source {
  if (file.type === "scene" && parameters.removable_lids && file.removed.size && !file.joints.some(j => j.is_on) && parameters.piece_style !== "bricks") {
    const whole = orient_scene(file.scene, file.up, file.turns);
    const lid = lid_body(whole);
    if (lid !== undefined && (file.removed.size === 1 && file.removed.has(lid) ||
        file.removed.size === whole.body_names!.length - 1 && !file.removed.has(lid))) {
      return { type: "scene", scene: whole, section: file.removed.has(lid) ? "tub" : "lid" };
    }
  }
  // Keep CAD face information for thin trim sampling in the build worker.
  return file.type === "image" ? { type: "image", image: file.image } : { type: "scene", scene: used_scene(file) };
}

function stop_engine(): void {
  if (reading_step) {
    ++load_id;
    reading_step.abort();
    reading_step = undefined;
  }
  worker?.terminate();
  is_running = false;
  hide_progress();
  draw_generate_bar();
}

function start_engine(): void {
  if (!opened || reading_step) return;
  mobile?.close();
  // A running job works with old settings, so stop it.
  worker?.terminate();
  started = performance.now();
  is_running = true;
  is_current = false;
  draw_generate_bar();
  worker = new Worker(new URL("../engine.worker.ts", import.meta.url), { type: "module" });
  show_error("");
  show_progress("Starting", 0);
  worker.onmessage = ({ data }: MessageEvent<EngineReply>) => {
    if (data.type === "progress") show_progress(data.stage, data.fraction);
    else if (data.type === "error") fail(data.message);
    else finish(data.result);
  };
  worker.onerror = (event) => fail(event.message || "The brick engine stopped.");
  // Only options that this piece style supports go to the engine.
  const is_detailed = parameters.piece_style === "bricks_and_plates";
  const request: EngineRequest = {
    source: make_source(opened),
    parameters: { ...parameters, joints: opened.type === "scene" ? orient_joints(active_joints(opened.joints), opened.up, opened.turns) : [], use_slopes: is_detailed && parameters.use_slopes, use_tiles: is_detailed && parameters.use_tiles, use_side_studs: is_detailed && parameters.use_side_studs },
  };
  worker.postMessage(request);
}

function fail(message: string): void {
  is_running = is_current = false;
  hide_progress();
  draw_generate_bar();
  show_error(message);
}

function finish(next: GenerationResult, seconds = (performance.now() - started) / 1000): void {
  is_running = false;
  is_current = true;
  build_seconds = seconds;
  hide_progress();
  bricks_panel.load(next, pending_edits ?? bricks_panel.snapshot());
  pending_edits = undefined;
  result = next;
  pages = make_pages(next);
  list_connection_pieces(next);
  build_order = make_build_order(pages);
  page_index = Math.min(page_index, pages.length - 1);
  viewer.load(next.model);
  element<HTMLInputElement>("lid_lift").value = "0";
  motion_panel.load(next.model);
  timelapse_panel.load(next.model, build_order.pieces);
  for (const name of view_names) element<HTMLButtonElement>(`tab_${name}`).disabled = false;
  joints_panel.show_result(next.model.joints);
  palette_panel.show(next.palette);
  write_sizes();
  picture_maker?.load(next.model);
  const slider = element<HTMLInputElement>("step_slider");
  slider.max = String(pages.length);
  update_visibility();
  draw_generate_bar();
  const from_scene = current_view === "source" && opened?.type === "scene";
  const direction = should_aim && !from_scene ? overview_direction(next.model) : viewer.direction();
  show_view(reopen_view ?? (current_view === "source" ? "model" : current_view));
  reopen_view = undefined;
  if (current_view === "model") viewer.aim(all_ids(), direction);
  should_aim = false;
  document.body.dataset.ready = String(next.model.pieces.length);
}

function all_ids(): number[] {
  return result!.model.pieces.map((_, id) => id);
}

function show_progress(stage: string, fraction: number): void {
  element("progress").hidden = false;
  element("progress_text").textContent = stage;
  element("progress_bar").style.width = `${Math.round(100 * fraction)}%`;
}

function hide_progress(): void {
  element("progress").hidden = true;
}

function show_error(message: string): void {
  element("error").textContent = message;
  element("error").hidden = message === "";
}

// ---------- Views ----------

function show_view(view: ViewName): void {
  const changed = view !== current_view;
  const comparing = opened?.type === "scene" && ((view === "model" && current_view === "source") || (view === "source" && current_view === "model"));
  const direction = comparing ? viewer.direction() : undefined;
  current_view = view;
  for (const name of view_names) element(`tab_${name}`).setAttribute("aria-selected", String(name === view));
  // On a narrow screen the row of tabs scrolls.
  const tab = element(`tab_${view}`);
  if (tab.parentElement) tab.parentElement.scrollLeft = tab.offsetLeft - tab.parentElement.offsetLeft - 40;
  element("stage").hidden = view === "parts" || view === "compare";
  element("comparison").hidden = view !== "compare";
  element("parts_view").hidden = view !== "parts";
  element("motion").hidden = view !== "model" || !motion_panel.has_joints;
  element("lid_controls").hidden = view !== "model" || !result?.model.pieces.some(p => p.section === "lid");
  viewer.lift_lid(0);
  if (view !== "model") motion_panel.reset();
  if (view !== "film") timelapse_panel.close();
  element("film_controls").hidden = element("film_count").hidden = view !== "film";
  const is_picture = view === "source" && opened?.type === "image";
  element("source_picture").hidden = !is_picture;
  element("canvas").hidden = is_picture;
  update_visibility();
  element("source_hint").hidden = !(view === "source" && opened?.type === "scene") && !(view === "model" && result);
  element("source_hint").textContent = `Click a ${view === "model" ? "brick" : paint_panel.mode === "faces" ? "face" : paint_panel.mode === "materials" ? "material" : "body"} to select it. Then choose its color.`;
  element("export_row").hidden = view === "source" || !result;
  element("connection_tools").hidden = view === "source" || !result || !element("connection_piece").childElementCount;
  show_footer(view);
  if (view === "source" && opened?.type === "scene") {
    viewer.show_source();
    if (changed) viewer.aim_source(direction ?? overview_for_size(measure_source(opened).size));
  }
  element("step_overlay").hidden = element("step_controls").hidden = view !== "steps";
  if (!result) return;
  if (view === "model") {
    update_lid();
    viewer.show(all_ids(), bricks_panel.selected);
    if (changed) viewer.aim(all_ids(), direction ?? overview_direction(result.model));
  }
  if (view === "steps") show_page(page_index, true);
  if (view === "film") timelapse_panel.open();
  if (view === "parts") show_parts(result);
  if (view === "compare") show_comparison();
}

function show_footer(view: ViewName): void {
  if (view === "source" || !result) show_source_stats();
  else show_stats(result);
  mobile?.sync();
}

function load_source(file: OpenedFile): void {
  if (file.type === "scene") {
    viewer.source.load(orient_scene(file.scene, file.up, file.turns));
    viewer.source.mark(paint_panel.marked_bodies, file.removed, paint_panel.faces);
    return;
  }
  const picture = element<HTMLCanvasElement>("source_picture");
  [picture.width, picture.height] = [file.image.width, file.image.height];
  picture.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(file.image.data), file.image.width, file.image.height), 0, 0);
}

function shows_whole_build(): boolean {
  return document.querySelector<HTMLInputElement>('input[name="step_scope"]:checked')?.value === "whole";
}

function show_page(index: number, is_aimed = false): void {
  element("restore_step").hidden = true;
  page_index = Math.min(pages.length - 1, Math.max(0, index));
  const page = pages[page_index];
  const is_whole = shows_whole_build();
  if (is_whole) {
    // The camera stays where the person put it, so that the model grows in one place.
    viewer.show(build_order.pieces.slice(0, build_order.counts[page_index]), new Set(page.added));
    if (is_aimed) viewer.aim(all_ids(), overview_direction(result!.model), 1.3);
  } else {
    const shown = shown_pieces(page);
    viewer.show(shown, new Set(page.added));
    viewer.aim(shown, step_direction(page.view), 1.45);
  }
  element("step_label").textContent = is_whole ? `${page_index + 1} / ${pages.length}` : page.label;
  element<HTMLInputElement>("step_slider").value = String(page_index + 1);
  element<HTMLButtonElement>("step_back").disabled = page_index === 0;
  element<HTMLButtonElement>("step_next").disabled = page_index === pages.length - 1;
  element("step_parts").replaceChildren(
    ...page.parts.map(({ part, colour, quantity }) => {
      const item = document.createElement("li");
      item.title = `${parts[part].name}, ${colours[colour].name}`;
      item.append(part_image(part, colour), `${quantity}x`);
      return item;
    }),
  );
  const hints: string[] = [];
  if (is_whole) hints.push(`${build_order.counts[page_index].toLocaleString("en-US")} of ${build_order.pieces.length.toLocaleString("en-US")} pieces are in place.`);
  if (page.attached.length > 0) hints.push(`Attach sub-assembly ${attach_text(page)}.`);
  if (page.instruction) hints.push(page.instruction);
  if (page.assembly_name) hints.push(`Build sub-assembly ${page.assembly_name} apart from the model.`);
  if (page.is_turned && !is_whole) hints.push("Turn the model.");
  element("step_hint").textContent = hints.join(" ");
}

/** The first appearance is the actual installation step. A later step
 * can include the same piece again when a subassembly is attached. */
function list_connection_pieces({ model, stability, repaired_pieces }: GenerationResult): void {
  const list = element<HTMLSelectElement>("connection_piece");
  list.replaceChildren();
  if (!stability.weak_joints.length && !repaired_pieces?.length) return;
  const first = new Map<number, number>();
  pages.forEach((page, n) => {
    for (const id of page.added) if (!first.has(id)) first.set(id, n);
  });
  const entry = (id: number, reason: string) => {
    const step = first.get(id);
    if (step === undefined) return;
    const { part } = model.pieces[id];
    const label = `${reason} · Step ${pages[step].label} · ${parts[part].name} (#${parts[part].bricklink})`;
    list.add(new Option(label, `${id}/${step}`));
  };
  stability.weak_joints.forEach(([a, b], i) => {
    entry(a, `High load ${i + 1} · Support`);
    entry(b, `High load ${i + 1} · Overhang`);
  });
  for (const id of repaired_pieces ?? []) entry(id, "Repair");
}

function inspect_connection(): void {
  const option = element<HTMLSelectElement>("connection_piece").selectedOptions[0];
  if (!option || !result) return;
  const [id, step] = option.value.split("/").map(Number);
  const { size_x, size_y, colour, part } = result.model.pieces[id];
  page_index = step;
  show_view("steps");
  const page = pages[step];
  const visible = shows_whole_build() ? build_order.pieces.slice(0, build_order.counts[step]) : shown_pieces(page);
  viewer.show(visible, new Set([id]));
  viewer.aim([id], step_direction(page.view), Math.max(2, 10 / Math.max(size_x, size_y)));
  element("step_hint").textContent = `${colours[colour].name} · ${parts[part].name} · #${parts[part].bricklink}`;
  element("restore_step").hidden = false;
  element("stage").scrollIntoView({ block: "nearest" });
}

function part_image(part: number, colour: number): HTMLImageElement {
  const image = new Image();
  image.src = pictures().part_icon(part, colour);
  image.alt = `${parts[part].name}, ${colours[colour].name}`;
  return image;
}

function show_parts({ bom }: GenerationResult): void {
  const has_stock = parameters.inventory.length > 0;
  const { rows, owned, needed, cost } = purchase_list(bom, parameters.inventory);
  element("shopping").hidden = !has_stock;
  element("purchase_summary").textContent = owned.toLocaleString() + " from your collection · " + needed.toLocaleString() + " to buy · $" + cost.toFixed(2) + " estimated";
  element<HTMLButtonElement>("buy_xml").disabled = !needed;
  document.querySelectorAll<HTMLElement>(".stock_column").forEach(cell => cell.hidden = !has_stock);
  element("price_heading").textContent = has_stock ? "Est. to buy" : "Est. cost";
  const only_missing = has_stock && element<HTMLInputElement>("only_missing").checked;
  element("parts_body").replaceChildren(
    ...rows.filter(row => !only_missing || row.buy).map(({ part, colour, quantity, unit_cost, use, buy }) => {
      const row = document.createElement("tr");
      const cell = (...content: (Node | string)[]) => {
        const node = document.createElement("td");
        node.append(...content);
        row.append(node);
        return node;
      };
      const swatch = document.createElement("i");
      swatch.style.background = `rgb(${colours[colour].rgb.join(",")})`;
      cell(part_image(part, colour), parts[part].bricklink);
      const link = document.createElement("a");
      link.href = "https://www.bricklink.com/v2/catalog/catalogitem.page?P=" + encodeURIComponent(parts[part].bricklink);
      link.textContent = parts[part].name;
      link.target = "_blank";
      link.rel = "noreferrer";
      cell(link);
      cell(swatch, colours[colour].name);
      cell(String(quantity)).className = "number";
      if (has_stock) {
        cell(String(use)).className = "number";
        cell(String(buy)).className = buy ? "number shortage" : "number";
      }
      cell("$" + (buy * unit_cost).toFixed(2)).className = "number";
      return row;
    }),
  );
}

/** Outer size of the build in the chosen unit. */
function size_text({ size_mm }: GenerationResult, separator: string): string {
  const unit = element<HTMLSelectElement>("unit").value;
  return size_mm.map((value) => (value / millimetres_per_unit[unit]).toFixed(unit === "in" ? 1 : 0)).join(separator);
}

function show_stats({ model, bom, cost, stability, notes }: GenerationResult): void {
  const unit = element<HTMLSelectElement>("unit").value;
  const stats: [string, string][] = [
    ["Pieces", model.pieces.length.toLocaleString("en-US")],
    ["Different parts", String(bom.length)],
    [`Size W × D × H, ${unit}`, size_text(result!, " × ")],
    ["Estimated cost", `$${cost.toFixed(0)}`],
    ["Stability", `${stability.score} / 100`],
    ["Steps", String(pages.length)],
  ];
  if (parameters.inventory.length) {
    const { needed, cost } = purchase_list(bom, parameters.inventory);
    stats.push(["To buy", needed.toLocaleString() + " · $" + cost.toFixed(2)]);
  }
  write_stats(stats);
  const weak = stability.weak_joints.length;
  const lines = weak > 0 ? [...notes, `${weak} ${weak === 1 ? "connection carries" : "connections carry"} a high load in the estimate. Inspect both pieces or try another layout.`] : notes;
  write_notes(lines);
}

function show_source_stats(): void {
  write_notes([]);
  if (!opened) return write_stats([]);
  if (opened.type === "image") return write_stats([["Picture", `${opened.image.width} × ${opened.image.height} pixels`]]);
  const { size } = measure_source(opened);
  const { scene, removed } = opened;
  const total = scene.part_names?.length ?? 1;
  const kinds = scene.body_solids?.filter((_,id) => !removed.has(id));
  const known = kinds?.filter(v => v !== undefined).length ?? 0;
  const solid = kinds?.filter(Boolean).length ?? 0;
  const status = [solid && `${solid} solid${solid === 1 ? "" : "s"}`,
    known > solid && `${known-solid} open shell${known-solid === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
  write_stats([
    ["Bodies", opened.removed.size > 0 ? `${total - opened.removed.size} of ${total}` : String(total)],
    ...(known ? [["CAD geometry", status] as [string,string]] : []),
    ["Size in the file W × D × H", size.map((value) => value.toLocaleString("en-US", { maximumSignificantDigits: 4 })).join(" × ")],
    ["Triangles", (opened.scene.positions.length / 9).toLocaleString("en-US")],
  ]);
}

function write_stats(stats: [string, string][]): void {
  element("stats").replaceChildren(
    ...stats.map(([name, value]) => {
      const group = document.createElement("div");
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = name;
      detail.textContent = value;
      group.append(term, detail);
      return group;
    }),
  );
}

function write_notes(lines: string[]): void {
  element("notes").replaceChildren(
    ...lines.map((line) => {
      const item = document.createElement("li");
      item.textContent = line;
      return item;
    }),
  );
}

// ---------- Files ----------

function open_source(next: OpenedFile, project?: Project): void {
  mobile?.close();
  show_error("");
  ++load_id;
  pinned = undefined;
  comparison.reset();
  pending_edits = project?.edits;
  reopen_view = project?.built && project.view !== "compare" && project.view !== "film" ? project.view as ViewName : undefined;
  project_message(project ? "Project opened locally." : "");
  element<HTMLInputElement>("only_missing").checked = false;
  stop_engine();
  opened = next;
  is_current = false;
  result = undefined;
  bricks_panel.load(undefined);
  page_index = project?.page ?? 0;
  if (project) {
    target_before_example = project.previous_target;
    custom_target = !!project.custom_target;
    parameters = project.parameters;
    element<HTMLSelectElement>("unit").value = project.unit;
  } else Object.assign(parameters, { colour_swaps: [], preferred_tyre: "", lock_width: false, lock_depth: false, lock_height: false, keep_proportions: true });
  joints_panel.load(next.type === "scene" ? next.joints : [], (next.type === "scene" && next.scene.body_names) || []);
  should_aim = true;
  element<HTMLInputElement>("use_example_colours").checked = project?.example_colours ?? true;
  if (!project && next.type === "scene" && !next.scene.has_colour) set_uncoloured_source(next);
  components_panel.load(next.type === "scene" ? list_components(next.scene) : [], next.type === "scene" ? next.removed : new Set(), next.type === "scene" ? next.scene : undefined);
  paint_panel.load(next.type === "scene" ? next.scene : undefined);
  if (project && next.type === "scene") {
    current_view = "source";
    components_panel.restore(project.organisation, project.selection.components);
    paint_panel.restore(project.selection);
  }
  palette_panel.show([]);
  show_inventory();
  element("file_name").textContent = next.name;
  element("export_status").textContent = "";
  write_controls();
  for (const name of view_names) element<HTMLButtonElement>(`tab_${name}`).disabled = name !== "source";
  load_source(next);
  // A new file always starts with a new view of the source.
  current_view = "parts";
  show_view("source");
  draw_generate_bar();
  document.body.dataset.ready = "source";
  if (project?.built) start_engine();
}

function project_message(message: string): void {
  element("mobile_project_status").textContent = message;
  element("project_status").textContent = message;
  element("project_status").hidden = !message;
}

function project_data(): Uint8Array {
  return encode_project({
    file: opened!, parameters, view: current_view, page: page_index, built: !!result && is_current,
    previous_target: target_before_example, custom_target,
    unit: element<HTMLSelectElement>("unit").value,
    example_colours: element<HTMLInputElement>("use_example_colours").checked,
    organisation: components_panel.organisation, selection: paint_panel.snapshot(),
    edits: pending_edits ?? bricks_panel.snapshot(),
  });
}

function show_comparison(): void {
  if (!opened || !result) return;
  const source: Source = opened.type === "scene" ? { type: "scene", scene: used_scene(opened) } : opened;
  try {
    comparison.show(source, { result, seconds: build_seconds }, pinned, parameters);
  } catch (error) {
    show_error(error instanceof Error ? error.message : "The comparison could not be drawn.");
  }
}

function pin_build(): boolean {
  if (!is_current || !result || is_running) return false;
  try {
    pinned = { data: project_data(), result: structuredClone(result), seconds: build_seconds };
    comparison.use_pin();
    return true;
  } catch (error) {
    show_error(error instanceof Error ? error.message : "The pin could not be created.");
    return false;
  }
}

element("pin_build").addEventListener("click", () => {
  if (pin_build()) show_comparison();
});
element("restore_build").addEventListener("click", () => {
  if (!pinned || is_running) return;
  const choice = pinned;
  const project = decode_project(choice.data.buffer as ArrayBuffer);
  const alternative = pin_build() ? pinned : undefined;
  open_source(project.file, { ...project, built: false });
  pinned = alternative;
  if (pinned) comparison.use_pin();
  reopen_view = "compare";
  finish(choice.result, choice.seconds);
});
for (const [button, factor] of [["smaller_build", 1 / 1.5], ["larger_build", 1.5]] as const) {
  element(button).addEventListener("click", () => {
    if (!pinned && !pin_build()) return;
    comparison.use_pin();
    parameters.target_pieces = Math.min(50000, Math.max(20, Math.round(parameters.target_pieces * factor)));
    write_controls();
    start_engine();
  });
}

async function save_project(): Promise<void> {
  if (!opened || is_running) return;
  const button = element<HTMLButtonElement>("save_project");
  button.disabled = true;
  try {
    const data = project_data();
    const saved = await save_file(export_name() + ".foe", new Blob([data as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }));
    if (saved === "saved") project_message("Saved locally with source and edits." + (parameters.inventory.length ? " Includes your parts inventory." : "") + (result && !is_current ? " Generate after reopening to apply changed settings." : ""));
  } catch (error) {
    project_message(error instanceof Error ? error.message : "This project could not be saved.");
  } finally {
    button.disabled = false;
  }
}

async function open_file(file: File): Promise<void> {
  stop_engine();
  show_error("");
  show_progress("Opening the file", 0);
  const id = ++load_id;
  try {
    if (extension_of(file.name) === "foe") {
      const project = decode_project(await file.arrayBuffer());
      if (id === load_id) open_source(project.file, project);
    } else if (image_extensions.includes(extension_of(file.name)) || file.type.startsWith("image/")) {
      const image = await load_image(file);
      if (id !== load_id) return;
      leave_example();
      open_source({ name: file.name, type: "image", image });
    } else {
      if (["stp","step"].includes(extension_of(file.name))) {
        reading_step = new AbortController();
        draw_generate_bar();
        show_progress("Reading STEP bodies, faces and colors", 0.1);
      }
      const buffer = await file.arrayBuffer();
      if (id !== load_id) return;
      const { scene: loaded, up } = await load_model(file.name, buffer, reading_step?.signal, show_progress);
      if (id !== load_id) return;
      reading_step = undefined;
      leave_example();
      const scene = find_components(loaded, "bodies");
      open_source({ name: file.name, type: "scene", scene, up, turns: 0, joints: [], removed: new Set() });
    }
  } catch (error) {
    if (id !== load_id) return;
    reading_step = undefined;
    // Loaders throw technical errors for damaged files. Our own messages use the plain Error type.
    const is_readable = error instanceof Error && error.constructor === Error;
    fail(is_readable ? error.message : `${file.name} could not be read. The file is damaged or has a different format.`);
  }
}

/** Give back the piece target that an example replaced. */
function leave_example(): void {
  parameters.target_pieces = target_before_example ?? parameters.target_pieces;
  target_before_example = undefined;
}

/** Match the source preview to the base color. Suggested palettes exist only for uncolored examples. */
function set_uncoloured_source({ scene, suggested }: OpenedScene): void {
  set_base_colours(scene, parameters.base_colour, element<HTMLInputElement>("use_example_colours").checked ? suggested : undefined);
}

function update_base_colour(): void {
  if (opened?.type !== "scene" || (opened.scene.has_colour && !opened.suggested)) return;
  set_uncoloured_source(opened);
  load_source(opened);
  components_panel.update_colours(list_components(opened.scene));
  paint_panel.update_base_colour();
  update_visibility();
  if (current_view === "source") viewer.request_frame();
}

async function open_model_example({ load, name, up, detail, suggested }: (typeof model_examples)[string]): Promise<void> {
  stop_engine();
  show_error("");
  show_progress("Opening the example", 0);
  const id = ++load_id;
  try {
    const { default: data_url } = await load();
    if (id !== load_id) return;
    const scene = find_components(read_example(Uint8Array.from(atob(data_url.slice(data_url.indexOf(",") + 1)), (letter) => letter.charCodeAt(0))), "bodies");
    leave_example();
    if (!custom_target && parameters.sizing === "pieces" && parameters.target_pieces === default_parameters.target_pieces) {
      target_before_example = parameters.target_pieces;
      parameters.target_pieces = detail;
    }
    open_source({ name: `Example: ${name}`, type: "scene", scene, up, turns: 0, joints: [], removed: new Set(), suggested: scene.has_colour ? undefined : suggested });
  } catch (error) {
    if (id !== load_id) return;
    console.error(error);
    fail("The example could not be loaded. Reload the page and try again.");
  }
}

function open_sample(name: string): void {
  if (model_examples[name]) {
    void open_model_example(model_examples[name]);
    return;
  }
  leave_example();
  if (name === "heart") open_source({ name: "Example: heart", type: "image", image: sample_heart() });
  else open_source({ name: `Example: ${name}`, type: "scene", scene: find_components(name === "duck" ? sample_duck() : sample_house(), "bodies"), up: "z", turns: 0, joints: [], removed: new Set() });
}

function export_name(): string {
  return (opened?.name ?? "model").replace(/^Example: /, "").replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "model";
}

async function run_export(button: HTMLButtonElement, action: (status: (text: string) => void) => Promise<string>): Promise<void> {
  if (!result) return;
  const status = (text: string) => (element("export_status").textContent = text);
  button.disabled = true;
  try {
    status(await action(status));
  } catch (error) {
    status(error instanceof Error ? error.message : String(error));
  } finally {
    button.disabled = false;
  }
}

function show_inventory(extra = ""): void {
  const items = parameters.inventory;
  const total = items.reduce((sum, row) => sum + row[2], 0);
  const message = items.length ? total.toLocaleString() + " pieces · " + items.length + " part and color combinations." : "Import a parts list to see what you already have and what to buy.";
  element("inventory_status").textContent = extra ? message + " " + extra : message;
  element("stock_option").hidden = element("clear_inventory").hidden = !items.length;
  element("open_inventory").textContent = items.length ? "Replace list" : "Import CSV or XML";
}

function change_inventory(inventory: DesignParameters["inventory"], extra = ""): void {
  const previous = parameters.inventory.length;
  parameters.inventory = inventory;
  show_inventory(extra);
  element<HTMLInputElement>("only_missing").checked = false;
  if (result && current_view === "parts") show_parts(result);
  show_footer(current_view);
  if (parameters.use_inventory && (inventory.length || previous)) mark_changed();
}

function listen_to_exports(): void {
  element("open_inventory").addEventListener("click", () => element("inventory_input").click());
  element("clear_inventory").addEventListener("click", () => change_inventory([]));
  element("use_inventory").addEventListener("change", () => {
    parameters.use_inventory = element<HTMLInputElement>("use_inventory").checked;
    mark_changed();
  });
  element("inventory_input").addEventListener("change", async (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error("Choose a parts list under 8 MB.");
      const { inventory, ignored, format } = parse_inventory(await file.text());
      change_inventory(inventory, format + (ignored ? " · Skipped " + ignored + " unrecognized or invalid rows." : " imported."));
    } catch (e) {
      show_inventory(e instanceof Error ? e.message : "Could not read this parts list.");
    }
  });
  element("only_missing").addEventListener("change", () => { if (result) show_parts(result); });
  element("buy_xml").addEventListener("click", ({ currentTarget }) =>
    run_export(currentTarget as HTMLButtonElement, async () => {
      const { missing } = purchase_list(result!.bom, parameters.inventory);
      const saved = await save_file(export_name() + "-to-buy.xml", new Blob([bricklink_xml(missing)], { type: "application/xml" }));
      return saved === "saved" ? "BrickLink list saved with only missing parts." : "";
    }));

  element("save_book").addEventListener("click", ({ currentTarget }) =>
    run_export(currentTarget as HTMLButtonElement, async (status) => {
      const name = export_name();
      const book = await make_book(result!, name, pictures(), `${size_text(result!, " x ")} ${element<HTMLSelectElement>("unit").value}`, (fraction) => status(`Drawing the steps: ${Math.round(100 * fraction)}%`));
      return (await save_file(`${name}-instructions.pdf`, book)) === "saved" ? "Instructions saved." : "";
    }),
  );
  element("save_package").addEventListener("click", ({ currentTarget }) =>
    run_export(currentTarget as HTMLButtonElement, async () => {
      const { model, root, bom } = result!;
      const name = export_name();
      const pick_a_brick = pick_a_brick_csv(bom);
      const files: Record<string, string> = {
        "bricklink-wanted-list.xml": bricklink_xml(bom),
        "rebrickable-parts.csv": rebrickable_csv(bom),
        "pick-a-brick.csv": pick_a_brick.csv,
        "parts-list.csv": full_csv(bom),
        [`${name}.ldr`]: ldraw_file(model, root, name),
      };
      if (parameters.inventory.length) {
        const { missing } = purchase_list(bom, parameters.inventory);
        files["to-buy/bricklink-wanted-list.xml"] = bricklink_xml(missing);
        files["to-buy/rebrickable-parts.csv"] = rebrickable_csv(missing);
        files["to-buy/parts-list.csv"] = full_csv(missing);
        files["to-buy/pick-a-brick.csv"] = pick_a_brick_csv(missing).csv;
      }
      const zip = zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])));
      const outcome = await save_file(`${name}-parts.zip`, new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
      const missing = pick_a_brick.missing.length;
      return outcome === "saved" ? `Parts files saved.${missing > 0 ? ` ${missing} parts have no element ID, so the Pick a Brick file leaves them out.` : ""}` : "";
    }),
  );
  element("copy_bricklink").addEventListener("click", ({ currentTarget }) =>
    run_export(currentTarget as HTMLButtonElement, async () => {
      await navigator.clipboard.writeText(bricklink_xml(result!.bom));
      return "Copied. On BrickLink, open Want, then Upload, then paste it as BrickLink XML.";
    }),
  );
}

// ---------- Palette, joints and motion ----------

const palette_panel = new PalettePanel(element("palette"), (source, target) => {
  const swaps = parameters.colour_swaps.filter(([from]) => from !== source);
  parameters.colour_swaps = source === target ? swaps : [...swaps, [source, target]];
  update_visibility();
  if (result) {
    const old = result.palette.find((entry) => entry.source === source);
    // Two design colours can share one real colour. Then the picture cannot show which pieces change.
    if (old && result.palette.filter(({ colour }) => colour === old.colour).length === 1) viewer.preview_colour(old.colour, target);
    show_palette();
  }
  mark_changed();
});
/** The colors of the build, with the swaps that a person chose after it. */
function show_palette(): void {
  if (result) palette_panel.show(result.palette.map((entry) => ({ ...entry, colour: new Map(parameters.colour_swaps).get(entry.source) ?? entry.source })));
}
/** Show the selected components and faces in the picture. */
function mark_selection(): void {
  if (opened?.type !== "scene") return;
  viewer.source.mark(paint_panel.marked_bodies, opened.removed, paint_panel.faces);
  mobile?.sync();
  if (current_view === "source") viewer.request_frame();
  else if (components_panel.selected.size > 0) show_view("source");
}
const bricks_panel = new BricksPanel(
  () => viewer.show(all_ids(), bricks_panel.selected),
  () => {
    if (!result) return;
    // The steps and the film hold the parts of each step, so make them again.
    pages = make_pages(result);
    timelapse_panel.load(result.model, build_order.pieces);
    viewer.load(result.model);
    picture_maker?.load(result.model);
    update_lid();
    viewer.show(all_ids(), bricks_panel.selected);
    show_palette();
    show_footer(current_view);
    draw_generate_bar();
  },
);
viewer.keep_colours(bricks_panel.painted);
const joints_panel = new JointsPanel(element("joints"), mark_changed);
const timelapse_panel = new TimelapsePanel(viewer, export_name);
const components_panel = new ComponentsPanel(
  element("components_section"),
  () => {
    paint_panel.components_changed();
    mark_selection();
  },
  () => {
    if (current_view === "source") show_source_stats();
    mark_changed();
  },
  names => {
    joints_panel.rename_bodies(names);
    const field = element<HTMLSelectElement>("lid_body");
    element("lid_body_field").hidden = element("lid_body_note").hidden = names.length < 2;
    field.replaceChildren(new Option("Detect automatically", ""), ...names.map((name,id) => new Option(`${id+1}. ${name}`,String(id))));
    field.value = opened?.type === "scene" ? String(opened.scene.lid_id ?? "") : "";
  },
);
element<HTMLSelectElement>("lid_body").addEventListener("change", ({ currentTarget }) => {
  if (opened?.type !== "scene") return;
  const value = (currentTarget as HTMLSelectElement).value;
  if (value === "") delete opened.scene.lid_id;
  else opened.scene.lid_id = Number(value);
  mark_changed();
});
const paint_panel = new PaintPanel(components_panel, mark_selection, (colour) => {
  viewer.source.repaint();
  if (current_view === "source") viewer.request_frame();
  // An earlier color swap must not change a color that the person chooses now.
  if (parameters.colour_swaps.some(([from]) => from === colour)) {
    parameters.colour_swaps = parameters.colour_swaps.filter(([from]) => from !== colour);
    update_visibility();
    show_palette();
  }
  mark_changed();
});
const motion_panel = new MotionPanel(element("motion"), (values) => viewer.pose(values));
function update_lid(refit = false): void {
  if (!result || element("lid_controls").hidden) return;
  const percent = element<HTMLInputElement>("lid_lift").valueAsNumber;
  const mm = Math.round(percent * Math.max(35, result.size_mm[2] * 0.6) / 100);
  element("lid_height").textContent = mm ? mm + " mm" : "Closed";
  element("lid_toggle").textContent = mm ? "Close" : "Open";
  viewer.lift_lid(mm);
  if (refit) {
    viewer.show(all_ids(), bricks_panel.selected);
    viewer.aim(all_ids(), viewer.direction());
  }
}
element("lid_lift").addEventListener("input", () => update_lid(true));
element("lid_toggle").addEventListener("click", () => {
  const lift = element<HTMLInputElement>("lid_lift");
  lift.value = lift.valueAsNumber ? "0" : "100";
  update_lid(true);
});
element("add_joint").addEventListener("click", () => joints_panel.add());
element("reset_palette").addEventListener("click", () => {
  parameters.colour_swaps = [];
  update_visibility();
  if (result) {
    for (const { source, colour } of result.palette) if (result.palette.filter((entry) => entry.colour === colour).length === 1) viewer.preview_colour(colour, source);
    show_palette();
  }
  mark_changed();
});

// ---------- Start ----------

element("base_colour").append(...colours.map((colour, index) => new Option(colour.name, String(index))));
const controls = element<HTMLFormElement>("controls");
controls.addEventListener("submit", (event) => event.preventDefault());
controls.addEventListener("input", (event) => {
  const { id } = event.target as HTMLElement;
  if (id === "file_input" || id === "up_axis" || (event.target as HTMLElement).closest("#joints, #paint_section, #bricks_section, #components_section, #project_tools, #inventory_section")) return;
  const lock = locks.find((item) => item.lock === id);
  if (lock && result && (event.target as HTMLInputElement).checked) {
    // A new lock keeps the size of the build as it is now.
    parameters[lock.size] = result.size_mm[locks.indexOf(lock)];
    parameters[lock.lock] = true;
    write_sizes();
  }
  if (id === "unit") {
    write_sizes();
    show_footer(current_view);
    return;
  }
  if ((event.target as HTMLInputElement).name === "image_mode") should_aim = true;
  if (id === "target_pieces") {
    custom_target = true;
    target_before_example = undefined;
  }
  controls_changed();
  if (id === "base_colour" || id === "use_example_colours") update_base_colour();
});
controls.addEventListener("change", (event) => {
  // Show the limited value after the person leaves the field.
  if ((event.target as HTMLInputElement).type === "number" && !(event.target as HTMLElement).closest("#joints")) write_controls();
});
element<HTMLSelectElement>("up_axis").addEventListener("change", ({ target }) => {
  if (opened?.type !== "scene") return;
  opened.up = (target as HTMLSelectElement).value as UpAxis;
  source_turned();
});
element("turn_source").addEventListener("click", () => {
  if (opened?.type !== "scene") return;
  opened.turns = (opened.turns + 1) % 4;
  source_turned();
});
function source_turned(): void {
  if (!opened) return;
  should_aim = true;
  load_source(opened);
  current_view = "parts";
  show_view("source");
  mark_changed();
}

element("generate").addEventListener("click", () => {
  if (reading_step) stop_engine();
  else if (is_running) mark_changed();
  else start_engine();
});

element("select_mode").addEventListener("change", () => show_view("source"));

function show_picker(id: string): void {
  if (!mobile?.pick()) element(id).scrollIntoView({ block: "nearest" });
}

// A drag, pinch or interrupted gesture must never paint, even if it ends
// where it started. Let the viewer handle rotation and zoom independently.
let press: { id: number; x: number; y: number } | undefined;
let tap: { x: number; y: number } | undefined;
const stage_canvas = element<HTMLCanvasElement>("canvas");
stage_canvas.addEventListener("pointerdown", ({ isPrimary, button, pointerId, clientX, clientY }) => {
  tap = undefined;
  press = isPrimary && button === 0 ? { id: pointerId, x: clientX, y: clientY } : undefined;
});
stage_canvas.addEventListener("pointercancel", () => tap = press = undefined);
stage_canvas.addEventListener("pointermove", ({ pointerId, clientX, clientY }) => {
  if (press && (pointerId !== press.id || Math.hypot(clientX - press.x, clientY - press.y) > 5)) press = undefined;
});
stage_canvas.addEventListener("pointerup", ({ pointerId, clientX, clientY }) => {
  const start = press;
  press = undefined;
  if (!start || pointerId !== start.id || Math.hypot(clientX - start.x, clientY - start.y) > 5) return;
  tap = { x: clientX, y: clientY };
});
// Changing the layout at pointerup lets the browser's follow-up click land
// on an unrelated button in the newly opened panel.
stage_canvas.addEventListener("click", () => {
  if (!tap) return;
  const { x: clientX, y: clientY } = tap;
  tap = undefined;
  if (current_view === "model" && result) {
    const piece = viewer.piece_at(clientX, clientY);
    if (piece === undefined) bricks_panel.clear_selection();
    else {
      bricks_panel.toggle(piece);
      show_picker("brick_picker");
    }
    return;
  }
  if (current_view !== "source" || opened?.type !== "scene") return;
  const place = viewer.source_at(clientX, clientY);
  if (!place) {
    components_panel.clear_selection();
    paint_panel.clear_selection();
    return;
  }
  if (paint_panel.mode === "faces") paint_panel.toggle_face(place.triangle);
  else if (paint_panel.mode === "materials") paint_panel.toggle_material(place.triangle);
  else components_panel.toggle(place.component);
  show_picker("paint_picker");
});
element("step_scope").addEventListener("change", () => show_page(page_index, true));
element("find_connection").addEventListener("click", inspect_connection);
element("connection_piece").addEventListener("change", () => {
  if (current_view === "steps" && !element("restore_step").hidden) inspect_connection();
});
element("restore_step").addEventListener("click", () => show_page(page_index, true));
element("another_layout").addEventListener("click", () => {
  parameters.seed++;
  start_engine();
});
element("reset_controls").addEventListener("click", () => {
  parameters = { ...default_parameters, inventory: parameters.inventory };
  target_before_example = undefined;
  custom_target = false;
  element<HTMLInputElement>("use_example_colours").checked = true;
  write_controls();
  controls_changed();
  update_base_colour();
});
element("samples").addEventListener("click", ({ target }) => {
  const name = (target as HTMLElement).dataset.sample;
  if (name) open_sample(name);
});
element("open_project").addEventListener("click", () => element("project_input").click());
element("save_project").addEventListener("click", save_project);
for (const id of ["file_input", "project_input"]) element<HTMLInputElement>(id).addEventListener("change", ({ target }) => {
  const input = target as HTMLInputElement;
  if (input.files?.[0]) void open_file(input.files[0]);
  input.value = "";
});
window.addEventListener("dragover", (event) => {
  event.preventDefault();
  document.body.classList.add("dragging");
});
window.addEventListener("dragleave", () => document.body.classList.remove("dragging"));
window.addEventListener("drop", (event) => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  const file = event.dataTransfer?.files[0];
  if (file) void open_file(file);
});
for (const name of view_names) element(`tab_${name}`).addEventListener("click", () => show_view(name));
element("step_back").addEventListener("click", () => show_page(page_index - 1));
element("step_next").addEventListener("click", () => show_page(page_index + 1));
element<HTMLInputElement>("step_slider").addEventListener("input", ({ target }) => show_page((target as HTMLInputElement).valueAsNumber - 1));
window.addEventListener("keydown", ({ key, target }) => {
  if (element<HTMLDialogElement>("library").open || document.documentElement.dataset.panel) return;
  if (current_view === "source" && (key === "Delete" || key === "Backspace") && !(target as HTMLElement).matches("input, select, textarea")) components_panel.remove_selected();
  if (current_view !== "steps" || (target as HTMLElement).matches("input, select, textarea")) return;
  if (key === "ArrowLeft") show_page(page_index - 1);
  if (key === "ArrowRight") show_page(page_index + 1);
});
listen_to_exports();
setup_library(part_image, () => parameters.inventory, change_inventory, () => result?.bom ?? []);
mobile = setup_mobile(
  () => ({
    view: current_view, file: opened?.name, picture: opened?.type === "image",
    pieces: result?.model.pieces.length, cost: result?.cost, pending: !is_current,
    cancel: !!reading_step, running: is_running, settings: parameters, materials: paint_panel.material_count,
    selection: paint_panel.mode === "faces" ? "face" : paint_panel.mode === "materials" ? "material" : "body",
  }),
  show_view,
  () => {
    if (current_view === "source" && opened?.type === "scene") viewer.aim_source(viewer.direction());
    if (current_view === "model" && result) viewer.aim(all_ids(), viewer.direction());
  },
);
write_controls();
open_sample("duck");
