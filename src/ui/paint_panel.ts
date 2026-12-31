import { colours } from "../core/catalog";
import { FaceFinder } from "../core/faces";
import type { SceneGeometry } from "../core/types";
import { make_colour_picker, swatch } from "./colour_picker";
import type { ComponentsPanel } from "./components_panel";

/** Value in `SceneGeometry.paint` for a triangle that keeps the colour of the file. */
const no_paint = -1;
const most_undo_steps = 10;

type SelectMode = "components" | "faces";

function element<Type extends HTMLElement>(id: string): Type {
  return document.getElementById(id) as Type;
}

/** Colours that a person gives to components or faces of the source, before the build. */
export class PaintPanel {
  /** Triangles of the selected faces. */
  readonly faces = new Set<number>();
  private face_count = 0;
  private scene: SceneGeometry | undefined;
  private finder: FaceFinder | undefined;
  private history: Int16Array[] = [];
  private readonly picker = make_colour_picker((colour) => this.paint(this.selected_triangles(), colour));
  private readonly angle = element<HTMLInputElement>("face_angle");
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
      if (this.mode === "faces") this.components.clear_selection();
      else this.clear_selection();
      this.draw();
    });
    this.angle.addEventListener("input", () => this.draw());
    this.source_colour.addEventListener("click", () => this.paint(this.selected_triangles(), no_paint));
    this.undo_button.addEventListener("click", () => {
      const before = this.history.pop();
      if (!before) return;
      this.scene!.paint!.set(before);
      this.changed();
    });
    this.clear_button.addEventListener("click", () => this.paint(this.triangles_with((colour) => colour !== no_paint), no_paint));
  }

  get mode(): SelectMode {
    return document.querySelector<HTMLInputElement>('input[name="select_mode"]:checked')?.value === "faces" ? "faces" : "components";
  }

  load(scene: SceneGeometry | undefined): void {
    this.scene = scene;
    this.finder = undefined;
    this.history = [];
    this.faces.clear();
    this.face_count = 0;
    if (scene) scene.paint ??= new Int16Array(scene.positions.length / 9).fill(no_paint);
    this.draw();
  }

  /** Select the face at this triangle, or remove it from the selection. */
  toggle_face(triangle: number): void {
    if (!this.scene) return;
    const face = this.find_faces().face_of(triangle, this.angle.valueAsNumber);
    if (this.faces.has(triangle)) {
      for (const member of face) this.faces.delete(member);
      this.face_count = this.faces.size === 0 ? 0 : Math.max(1, this.face_count - 1);
    } else {
      for (const member of face) this.faces.add(member);
      this.face_count++;
    }
    this.draw();
    this.on_mark();
  }

  clear_selection(): void {
    if (this.faces.size === 0) return;
    this.faces.clear();
    this.face_count = 0;
    this.draw();
    this.on_mark();
  }

  /** The component list has a new selection. Only one kind of selection exists at a time. */
  components_changed(): void {
    if (this.components.selected.size > 0) {
      document.querySelector<HTMLInputElement>('input[name="select_mode"][value="components"]')!.checked = true;
      this.faces.clear();
      this.face_count = 0;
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
    if (this.mode === "faces") return [...this.faces];
    const { selected } = this.components;
    const { part_ids, positions } = this.scene!;
    const triangles: number[] = [];
    for (let triangle = 0; triangle * 9 < positions.length; triangle++) if (selected.has(part_ids?.[triangle] ?? 0)) triangles.push(triangle);
    return triangles;
  }

  private paint(triangles: number[], colour: number): void {
    const paint = this.scene?.paint;
    if (!paint || triangles.length === 0) return;
    this.history.push(paint.slice());
    if (this.history.length > most_undo_steps) this.history.shift();
    for (const triangle of triangles) paint[triangle] = colour;
    this.changed(colour === no_paint ? undefined : colour);
  }

  /** The selection ends here, because its orange mark covers the new colour. */
  private changed(colour?: number): void {
    this.faces.clear();
    this.face_count = 0;
    this.components.clear_selection();
    this.draw();
    this.on_mark();
    this.on_paint(colour);
  }

  private draw(): void {
    const is_faces = this.mode === "faces";
    const count = is_faces ? this.face_count : this.components.selected.size;
    const noun = is_faces ? "face" : "component";
    element("paint_status").textContent = count > 0
      ? `${count} ${noun}${count === 1 ? " is" : "s are"} selected. Choose a color.`
      : `Select a ${noun} in the 3D view.`;
    element("face_angle_field").hidden = !is_faces || !this.scene || this.find_faces().is_exact;
    element("face_angle_value").textContent = `${this.angle.value}°`;
    for (const button of this.picker.querySelectorAll("button")) button.disabled = count === 0;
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
