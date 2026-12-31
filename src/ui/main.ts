import { colours, parts } from "../core/catalog";
import { find_components, list_components, surface_area, without_components } from "../core/components";
import { bricklink_xml, full_csv, ldraw_file, pick_a_brick_csv, rebrickable_csv } from "../core/exports";
import { default_parameters } from "../core/generate";
import { sample_duck, sample_heart, sample_house } from "../core/samples";
import { active_joints } from "../core/rigs";
import type { JointChoice } from "../core/rigs";
import { envelope_mm, stud_pitch_mm } from "../core/types";
import type { DesignParameters, GenerationResult, RasterImage, SceneGeometry, Source } from "../core/types";
import { scene_bounds } from "../core/voxelize";
import type { EngineReply, EngineRequest } from "../engine.worker";
import { extension_of, image_extensions, load_image, load_model, orient_joints, orient_scene } from "../input/load_model";
import type { UpAxis } from "../input/load_model";
import { example_settings, read_example, set_base_colours } from "../input/load_example";
import { attach_text, make_book, make_build_order, make_pages, shown_pieces } from "./book";
import type { BookPage, BuildOrder } from "./book";
import { BricksPanel } from "./bricks_panel";
import { ComponentsPanel } from "./components_panel";
import { JointsPanel } from "./joints_panel";
import { MotionPanel } from "./motion_panel";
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

type OpenedFile = { name: string } & ({ type: "scene"; scene: SceneGeometry; up: UpAxis; turns: number; joints: JointChoice[]; removed: Set<number>; suggested?: readonly string[] } | { type: "image"; image: RasterImage });
const view_names = ["source", "model", "steps", "film", "parts"] as const;
type ViewName = (typeof view_names)[number];

const millimetres_per_unit: Record<string, number> = { mm: 1, in: 25.4, studs: stud_pitch_mm };
const number_fields = ["target_pieces", "max_cost", "colour_count", "shell_studs", "image_depth_studs", "pieces_per_step"] as const;
const check_fields = ["use_slopes", "use_tiles", "use_side_studs", "reinforce", "remove_background", "dither", "lock_width", "lock_depth", "lock_height", "keep_proportions"] as const;
const choice_fields = ["sizing", "piece_style", "colour_mode", "stability", "image_mode"] as const;
/** Settings that belong to one design, so the browser does not keep them. */
const design_settings: (keyof DesignParameters)[] = ["colour_swaps", "joints", "lock_width", "lock_depth", "lock_height"];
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
  cooler: { load: () => import("../examples/cooler.bin?inline"), ...example_settings.cooler },
  box: { load: () => import("../examples/box.bin?inline"), ...example_settings.box },
};
const size_fields = { max_width: "max_width_mm", max_depth: "max_depth_mm", max_height: "max_height_mm" } as const;

let parameters: DesignParameters = { ...default_parameters, ...read_settings() };
let opened: OpenedFile | undefined;
let result: GenerationResult | undefined;
let pages: BookPage[] = [];
let build_order: BuildOrder = { pieces: [], counts: [] };
let page_index = 0;
let current_view: ViewName = "source";
/** False when a setting changed after the last build. */
let is_current = false;
let is_running = false;
let worker: Worker | undefined;
let should_aim = true;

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
  element("components_section").hidden = opened?.type !== "scene" || (opened.scene.part_names?.length ?? 0) < 2;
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
  button.textContent = is_running ? "Stop" : result ? "Generate again" : "Generate the model";
  button.classList.toggle("primary", is_running || !is_current);
  button.disabled = !opened;
  const notes: string[] = [];
  const painted = bricks_panel.painted.size;
  if (!is_running && painted > 0) notes.push(`A new build does not keep the colors of the ${painted === 1 ? "brick" : `${painted.toLocaleString("en-US")} bricks`} that you painted.`);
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
  return file.type === "image" ? { type: "image", image: file.image } : { type: "scene", scene: { ...used_scene(file), face_ids: undefined } };
}

function stop_engine(): void {
  worker?.terminate();
  is_running = false;
  hide_progress();
  draw_generate_bar();
}

function start_engine(): void {
  if (!opened) return;
  // A running job works with old settings, so stop it.
  worker?.terminate();
  is_running = is_current = true;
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

function finish(next: GenerationResult): void {
  is_running = false;
  hide_progress();
  result = next;
  pages = make_pages(next);
  build_order = make_build_order(pages);
  page_index = Math.min(page_index, pages.length - 1);
  bricks_panel.load(next);
  viewer.load(next.model);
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
  show_view(current_view === "source" ? "model" : current_view);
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
  element("stage").hidden = view === "parts";
  element("parts_view").hidden = view !== "parts";
  element("motion").hidden = view !== "model" || !motion_panel.has_joints;
  if (view !== "model") motion_panel.reset();
  if (view !== "film") timelapse_panel.close();
  element("film_controls").hidden = element("film_count").hidden = view !== "film";
  const is_picture = view === "source" && opened?.type === "image";
  element("source_picture").hidden = !is_picture;
  element("canvas").hidden = is_picture;
  update_visibility();
  element("source_hint").hidden = !(view === "source" && opened?.type === "scene") && !(view === "model" && result);
  element("source_hint").textContent = `Click a ${view === "model" ? "brick" : paint_panel.mode === "faces" ? "face" : "component"} to select it. Then choose its color.`;
  element("export_row").hidden = view === "source" || !result;
  show_footer(view);
  if (view === "source" && opened?.type === "scene") {
    viewer.show_source();
    if (changed) viewer.aim_source(direction ?? overview_for_size(measure_source(opened).size));
  }
  element("step_overlay").hidden = element("step_controls").hidden = view !== "steps";
  if (!result) return;
  if (view === "model") {
    viewer.show(all_ids(), bricks_panel.selected);
    if (changed) viewer.aim(all_ids(), direction ?? overview_direction(result.model));
  }
  if (view === "steps") show_page(page_index, true);
  if (view === "film") timelapse_panel.open();
  if (view === "parts") show_parts(result);
}

function show_footer(view: ViewName): void {
  if (view === "source" || !result) show_source_stats();
  else show_stats(result);
}

function load_source(file: OpenedFile): void {
  if (file.type === "scene") {
    viewer.source.load(orient_scene(file.scene, file.up, file.turns));
    viewer.source.mark(components_panel.selected, file.removed, paint_panel.faces);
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
  if (page.assembly_name) hints.push(`Build sub-assembly ${page.assembly_name} apart from the model.`);
  if (page.is_turned && !is_whole) hints.push("Turn the model.");
  element("step_hint").textContent = hints.join(" ");
}

function part_image(part: number, colour: number): HTMLImageElement {
  const image = new Image();
  image.src = pictures().part_icon(part, colour);
  image.alt = `${parts[part].name}, ${colours[colour].name}`;
  return image;
}

function show_parts({ bom }: GenerationResult): void {
  element("parts_body").replaceChildren(
    ...bom.map(({ part, colour, quantity, unit_cost }) => {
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
      cell(parts[part].name);
      cell(swatch, colours[colour].name);
      cell(String(quantity)).className = "number";
      cell(`$${(quantity * unit_cost).toFixed(2)}`).className = "number";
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
  write_stats(stats);
  const weak = stability.weak_joints.length;
  const lines = weak > 0 ? [...notes, `${weak} ${weak === 1 ? "connection between pieces carries" : "connections between pieces carry"} a high load. Choose the strongest stability or a solid core.`] : notes;
  write_notes(lines);
}

function show_source_stats(): void {
  write_notes([]);
  if (!opened) return write_stats([]);
  if (opened.type === "image") return write_stats([["Picture", `${opened.image.width} × ${opened.image.height} pixels`]]);
  const { size } = measure_source(opened);
  const total = opened.scene.part_names?.length ?? 1;
  write_stats([
    ["Bodies", opened.removed.size > 0 ? `${total - opened.removed.size} of ${total}` : String(total)],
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

function open_source(next: OpenedFile): void {
  stop_engine();
  opened = next;
  is_current = false;
  result = undefined;
  bricks_panel.load(undefined);
  page_index = 0;
  Object.assign(parameters, { colour_swaps: [], lock_width: false, lock_depth: false, lock_height: false, keep_proportions: true });
  joints_panel.load(next.type === "scene" ? next.joints : [], (next.type === "scene" && next.scene.body_names) || []);
  should_aim = true;
  element<HTMLInputElement>("use_example_colours").checked = true;
  if (next.type === "scene" && !next.scene.has_colour) set_uncoloured_source(next);
  components_panel.load(next.type === "scene" ? list_components(next.scene) : [], next.type === "scene" ? next.removed : new Set());
  paint_panel.load(next.type === "scene" ? next.scene : undefined);
  palette_panel.show([]);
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
}

async function open_file(file: File): Promise<void> {
  stop_engine();
  show_error("");
  show_progress("Opening the file", 0);
  leave_example();
  try {
    if (image_extensions.includes(extension_of(file.name)) || file.type.startsWith("image/")) {
      open_source({ name: file.name, type: "image", image: await load_image(file) });
    } else {
      const { scene: loaded, up } = await load_model(file.name, await file.arrayBuffer());
      const scene = find_components(loaded, "bodies");
      open_source({ name: file.name, type: "scene", scene, up, turns: 0, joints: [], removed: new Set() });
    }
  } catch (error) {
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
  update_visibility();
  if (current_view === "source") viewer.request_frame();
}

async function open_model_example({ load, name, up, detail, suggested }: (typeof model_examples)[string]): Promise<void> {
  stop_engine();
  show_error("");
  show_progress("Opening the example", 0);
  try {
    const { default: data_url } = await load();
    const scene = find_components(read_example(Uint8Array.from(atob(data_url.slice(data_url.indexOf(",") + 1)), (letter) => letter.charCodeAt(0))), "bodies");
    leave_example();
    if (!custom_target && parameters.sizing === "pieces" && parameters.target_pieces === default_parameters.target_pieces) {
      target_before_example = parameters.target_pieces;
      parameters.target_pieces = detail;
    }
    open_source({ name: `Example: ${name}`, type: "scene", scene, up, turns: 0, joints: [], removed: new Set(), suggested: scene.has_colour ? undefined : suggested });
  } catch (error) {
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

function listen_to_exports(): void {
  element("save_book").addEventListener("click", ({ currentTarget }) =>
    run_export(currentTarget as HTMLButtonElement, async (status) => {
      const name = export_name();
      const book = await make_book(result!, name, pictures(), `${size_text(result!, " x ")} ${element<HTMLSelectElement>("unit").value}`, (fraction) => status(`Drawing the steps: ${Math.round(100 * fraction)}%`));
      return (await save_file(`${name}-instructions.pdf`, book)) === "saved" ? "Instructions saved." : "";
    }),
  );
  element("save_package").addEventListener("click", ({ currentTarget }) =>
    run_export(currentTarget as HTMLButtonElement, async () => {
      const { strToU8, zipSync } = await import("fflate");
      const { model, root, bom } = result!;
      const name = export_name();
      const pick_a_brick = pick_a_brick_csv(bom);
      const files = {
        "bricklink-wanted-list.xml": bricklink_xml(bom),
        "rebrickable-parts.csv": rebrickable_csv(bom),
        "pick-a-brick.csv": pick_a_brick.csv,
        "parts-list.csv": full_csv(bom),
        [`${name}.ldr`]: ldraw_file(model, root, name),
      };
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
  viewer.source.mark(components_panel.selected, opened.removed, paint_panel.faces);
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
);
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
  if (id === "file_input" || id === "up_axis" || (event.target as HTMLElement).closest("#joints, #paint_section, #bricks_section")) return;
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
  if (is_running) mark_changed();
  else start_engine();
});

element("select_mode").addEventListener("change", () => show_view("source"));

/** Bring the colors into view beside the picture. On a narrow screen this would push the picture away. */
function show_picker(id: string): void {
  if (matchMedia("(min-width: 861px)").matches) element(id).scrollIntoView({ block: "nearest" });
}

// A click selects a component, a face or a brick. A drag turns the view.
let press: { x: number; y: number } | undefined;
const stage_canvas = element<HTMLCanvasElement>("canvas");
stage_canvas.addEventListener("pointerdown", ({ clientX, clientY }) => (press = { x: clientX, y: clientY }));
stage_canvas.addEventListener("pointerup", ({ clientX, clientY }) => {
  if (!press) return;
  if (Math.hypot(clientX - press.x, clientY - press.y) > 5) return;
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
  else components_panel.toggle(place.component);
  show_picker("paint_picker");
});
element("step_scope").addEventListener("change", () => show_page(page_index, true));
element("another_layout").addEventListener("click", () => {
  parameters.seed++;
  start_engine();
});
element("reset_controls").addEventListener("click", () => {
  parameters = { ...default_parameters };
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
element<HTMLInputElement>("file_input").addEventListener("change", ({ target }) => {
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
  if (current_view === "source" && (key === "Delete" || key === "Backspace") && !(target as HTMLElement).matches("input, select, textarea")) components_panel.remove_selected();
  if (current_view !== "steps" || (target as HTMLElement).matches("input, select, textarea")) return;
  if (key === "ArrowLeft") show_page(page_index - 1);
  if (key === "ArrowRight") show_page(page_index + 1);
});
listen_to_exports();
write_controls();
open_sample("duck");
