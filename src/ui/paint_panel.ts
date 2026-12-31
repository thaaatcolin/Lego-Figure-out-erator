import { colours } from "../core/catalog";
import { material_regions } from "../core/features";
import { FaceFinder } from "../core/faces";
import type { FaceMatch } from "../core/faces";
import type { SceneGeometry } from "../core/types";
import type { Selection } from "../input/project";
import { make_colour_picker, swatch } from "./colour_picker";
import type { ComponentsPanel } from "./components_panel";

/** Value in `SceneGeometry.paint` for a triangle that keeps the colour of the file. */
const no_paint = -1;
const most_undo_steps = 10;

type SelectMode = "materials" | "components" | "faces";

function element<Type extends HTMLElement>(id: string): Type {
  return document.getElementById(id) as Type;
}

/** Colours that a person gives to components or faces of the source, before the build. */
export class PaintPanel {
  /** Triangles of the selected faces. */
  readonly faces = new Set<number>();
  /** Clicks are replayed when the matching rule changes so the highlight always describes the next paint operation. */
  private seeds: number[] = [];
  private scene: SceneGeometry | undefined;
  private finder: FaceFinder | undefined;
  private history: { paint: Int16Array; detail: Uint8Array }[] = [];
  private materials?: ReturnType<typeof material_regions>;
  private chosen = new Set<number>();
  private active_body?: number;
  private readonly picker = make_colour_picker((colour) => this.paint(this.selected_triangles(), colour));
  private readonly angle = element<HTMLInputElement>("face_angle");
  private readonly match = element<HTMLSelectElement>("face_match");
  private readonly tolerance = element<HTMLInputElement>("face_tolerance");
  private readonly scope = element<HTMLInputElement>("face_scope");
  private readonly source_colour = element<HTMLButtonElement>("use_source_colour");
  private readonly undo_button = element<HTMLButtonElement>("undo_paint");
  private readonly clear_button = element<HTMLButtonElement>("clear_paint");

  constructor(
    private readonly components: ComponentsPanel,
    private readonly on_mark: () => void,
    /** `colour` is missing when paint was only removed. */
    private readonly on_paint: (colour?: number) => void,
  ) {
    element("paint_picker").append(this.picker);
    element("select_mode").addEventListener("change", () => {
      this.reset_selection();
      if (this.mode === "faces") this.components.clear_selection();
      this.components_changed();
      this.on_mark();
    });
    for (const control of [this.angle, this.match, this.tolerance, this.scope]) control.addEventListener("input", () => {
      this.faces.clear();
      for (const triangle of this.seeds) if (!this.faces.has(triangle)) this.apply_selection(triangle);
      this.draw();
      this.on_mark();
    });
    element("clear_face_selection").addEventListener("click", () => this.clear_selection());
    this.source_colour.addEventListener("click", () => this.paint(this.selected_triangles(), no_paint));
    this.undo_button.addEventListener("click", () => {
      const before = this.history.pop();
      if (!before) return;
      this.scene!.paint!.set(before.paint);
      this.scene!.detail!.set(before.detail);
      this.changed();
    });
    element("apply_detail").addEventListener("click", () => this.set_detail(this.selected_triangles(), Number(element<HTMLSelectElement>("detail_level").value)));
    element("clear_detail").addEventListener("click", () => this.set_detail(this.triangles_with(() => true), 0));
    this.clear_button.addEventListener("click", () => this.paint(this.triangles_with((colour) => colour !== no_paint), no_paint));
  }

  get mode(): SelectMode {
    return document.querySelector<HTMLInputElement>('input[name="select_mode"]:checked')!.value as SelectMode;
  }

  get material_count(): number {
    return this.chosen.size;
  }

  get marked_bodies(): Set<number> {
    return this.mode === "components" ? this.components.selected : new Set();
  }

  snapshot(): Selection {
    return {
      mode: this.mode, match: this.match.value, angle: this.angle.valueAsNumber, tolerance: this.tolerance.valueAsNumber,
      scope: this.scope.checked, components: [...this.components.selected], seeds: this.seeds,
      active_body: this.active_body, materials: [...this.chosen],
      faces: this.mode === "faces" ? Uint32Array.from(this.faces) : new Uint32Array(),
    };
  }

  restore(selection: Selection): void {
    this.reset_selection();
    document.querySelector<HTMLInputElement>('input[name="select_mode"][value="' + selection.mode + '"]')!.checked = true;
    this.angle.valueAsNumber = selection.angle;
    this.match.value = selection.match;
    this.tolerance.valueAsNumber = selection.tolerance;
    this.scope.checked = selection.scope;
    if (selection.mode === "materials") {
      this.active_body = selection.active_body;
      for (const id of selection.materials) {
        const region = this.materials?.regions[id];
        if (region && !this.components.removed.has(region.body)) this.choose(id, true);
      }
    } else if (selection.mode === "faces") {
      this.seeds = selection.seeds;
      for (const id of selection.faces) if (!this.components.removed.has(this.scene?.body_ids?.[id] ?? 0)) this.faces.add(id);
    }
    this.draw();
  }

  load(scene: SceneGeometry | undefined): void {
    this.scene = scene;
    this.finder = undefined;
    this.history = [];
    this.reset_selection();
    this.materials = scene && material_regions(scene);
    document.querySelector<HTMLInputElement>('input[name="select_mode"][value="materials"]')!.checked = true;
    if (scene) {
      scene.paint ??= new Int16Array(scene.positions.length / 9).fill(no_paint);
      scene.detail ??= new Uint8Array(scene.positions.length / 9);
    }
    this.draw();
  }

  private reset_selection(): void {
    this.faces.clear();
    this.seeds = [];
    this.chosen.clear();
    this.active_body = undefined;
  }

  /** An uncolored source has a single original material per body, even after changing the base color. */
  update_base_colour(): void {
    if (!this.scene) return;
    this.finder = undefined;
    this.materials = material_regions(this.scene);
    this.draw();
  }

  toggle_material(triangle: number): void {
    if (!this.materials) return;
    const id = this.materials.ids?.[triangle] ?? 0;
    const body = this.materials.regions[id].body;
    if (this.components.removed.has(body)) return;
    // A viewport click selects a surface only. Delete must never delete a whole body by accident.
    this.components.clear_selection();
    this.active_body = body;
    this.choose(id, !this.chosen.has(id));
    this.draw();
    this.on_mark();
  }

  private choose(id: number, on: boolean): void {
    if (on) this.chosen.add(id);
    else this.chosen.delete(id);
    for (const t of this.materials!.regions[id].triangles) {
      if (on) this.faces.add(t);
      else this.faces.delete(t);
    }
  }

  private draw_materials(): void {
    const box = element("material_choices");
    const ids = this.active_body === undefined ? [] : this.materials!.by_body[this.active_body];
    box.hidden = this.mode !== "materials" || ids.length < 2;
    box.replaceChildren();
    if (box.hidden) return;
    for (const id of ids) {
      const { name, rgb } = this.materials!.regions[id];
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-pressed", String(this.chosen.has(id)));
      const chip = document.createElement("i");
      chip.style.background = "rgb(" + rgb.join(",") + ")";
      button.append(chip, name);
      button.addEventListener("click", () => {
        this.choose(id, !this.chosen.has(id));
        this.draw();
        this.on_mark();
      });
      box.append(button);
    }
  }

  /** Select the face at this triangle, or remove it from the selection. */
  toggle_face(triangle: number): void {
    if (!this.scene) return;
    this.apply_selection(triangle);
    this.seeds = this.seeds.filter((seed) => this.faces.has(seed));
    if (this.faces.has(triangle)) this.seeds.push(triangle);
    this.draw();
    this.on_mark();
  }

  private apply_selection(triangle: number): void {
    const face = this.find_faces().face_of(triangle, this.angle.valueAsNumber, {
      mode: this.match.value as FaceMatch["mode"],
      tolerance: this.tolerance.valueAsNumber / 100,
      same_body: this.scope.checked,
      removed: this.components.removed,
    });
    if (this.faces.has(triangle)) {
      for (const member of face) this.faces.delete(member);
    } else {
      for (const member of face) this.faces.add(member);
    }
  }

  clear_selection(): void {
    this.reset_selection();
    this.components.clear_selection();
    this.draw();
    this.on_mark();
  }

  /** The list always edits complete bodies. Painting defaults to their largest material by surface area. */
  components_changed(): void {
    this.reset_selection();
    const { selected } = this.components;
    if (selected.size && this.mode === "faces") {
      document.querySelector<HTMLInputElement>('input[name="select_mode"][value="materials"]')!.checked = true;
    }
    if (this.mode === "materials" && this.materials) {
      for (const body of selected) {
        const id = this.materials.by_body[body]?.[0];
        if (id !== undefined) this.choose(id, true);
      }
      if (selected.size === 1) this.active_body = [...selected][0];
    }
    this.draw();
  }

  private find_faces(): FaceFinder {
    return (this.finder ??= new FaceFinder(this.scene!));
  }

  private triangles_with(accepts: (colour: number) => boolean): number[] {
    const triangles: number[] = [];
    this.scene?.paint?.forEach((colour, triangle) => {
      if (accepts(colour)) triangles.push(triangle);
    });
    return triangles;
  }

  private selected_triangles(): number[] {
    if (this.mode !== "components") return [...this.faces];
    const { selected } = this.components;
    const { part_ids, positions } = this.scene!;
    const triangles: number[] = [];
    for (let triangle = 0; triangle * 9 < positions.length; triangle++) if (selected.has(part_ids?.[triangle] ?? 0)) triangles.push(triangle);
    return triangles;
  }

  private remember(): void {
    this.history.push({ paint: this.scene!.paint!.slice(), detail: this.scene!.detail!.slice() });
    if (this.history.length > most_undo_steps) this.history.shift();
  }

  private set_detail(triangles: number[], level: number): void {
    const detail = this.scene?.detail;
    if (!detail || !triangles.some(t => detail[t] !== level)) return;
    this.remember();
    for (const triangle of triangles) detail[triangle] = level;
    this.changed();
  }

  private paint(triangles: number[], colour: number): void {
    const paint = this.scene?.paint;
    if (!paint || !triangles.some(t => paint[t] !== colour)) return;
    this.remember();
    for (const triangle of triangles) paint[triangle] = colour;
    this.changed(colour === no_paint ? undefined : colour);
  }

  /** The selection ends here, because its orange mark covers the new colour. */
  private changed(colour?: number): void {
    this.reset_selection();
    this.components.clear_selection();
    this.draw();
    this.on_mark();
    this.on_paint(colour);
  }

  private draw(): void {
    const is_faces = this.mode === "faces";
    const materials = this.mode === "materials";
    const count = materials ? this.chosen.size : is_faces && this.scene ? this.find_faces().count(this.faces, this.angle.valueAsNumber) : this.components.selected.size;
    const noun = materials ? "material" : is_faces ? "face" : "component";
    this.draw_materials();
    element("paint_status").textContent = count > 0
      ? `${count} ${noun}${count === 1 ? " is" : "s are"} selected. Choose a color.`
      : `Select a ${noun} in the 3D view.`;
    element("face_options").hidden = !is_faces;
    if (this.mode === "components" && count) element("paint_status").textContent = "Whole body selected. Paint will include glass, trim and every other material.";
    element("clear_face_selection").hidden = count === 0 && !this.components.selected.size;
    element<HTMLButtonElement>("apply_detail").disabled = count === 0;
    const totals = [0, 0, 0, 0];
    this.scene?.detail?.forEach(level => totals[level]++);
    const labels = ["", "preserved", "simplified", "opening"];
    const detail = totals.flatMap((n, i) => i && n ? [n.toLocaleString() + " " + labels[i]] : []);
    element("detail_status").textContent = "Source triangles · " + detail.join(" · ");
    element("detail_status").hidden = element("clear_detail").hidden = !detail.length;
    element("face_tolerance_field").hidden = this.match.value !== "colour";
    element("face_tolerance_value").textContent = this.tolerance.value === "0" ? "Exact" : this.tolerance.value;
    element("face_scope_field").hidden = !["plane", "colour", "shape"].includes(this.match.value) || (this.scene?.body_names?.length ?? 0) < 2;
    element("face_angle_field").hidden = !is_faces || !this.scene || !(this.match.value === "smooth" || (["single", "shape"].includes(this.match.value) && !this.find_faces().is_exact));
    element("face_angle_value").textContent = `${this.angle.value}°`;
    for (const button of this.picker.querySelectorAll<HTMLButtonElement>("button[data-colour]")) button.disabled = count === 0;
    this.source_colour.disabled = count === 0;
    this.undo_button.disabled = this.history.length === 0;
    const used = [...new Set(this.scene?.paint)].filter((colour) => colour !== no_paint);
    this.clear_button.disabled = used.length === 0;
    element("painted").replaceChildren(...used.map((colour) => this.make_row(colour)));
  }

  private make_row(colour: number): HTMLElement {
    const row = document.createElement("li");
    const { name } = colours[colour];
    const label = document.createElement("span");
    label.textContent = name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${name} from the source`);
    remove.addEventListener("click", () => this.paint(this.triangles_with((other) => other === colour), no_paint));
    row.append(swatch(colour), label, remove);
    return row;
  }
}
