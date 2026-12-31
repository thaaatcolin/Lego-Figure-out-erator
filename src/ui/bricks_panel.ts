import { colours, is_available } from "../core/catalog";
import { recolour_pieces, restore_colours } from "../core/recolour";
import type { PieceColour } from "../core/recolour";
import type { GenerationResult } from "../core/types";
import { make_colour_picker } from "./colour_picker";

const most_undo_steps = 50;

function element<Type extends HTMLElement>(id: string): Type {
  return document.getElementById(id) as Type;
}

/** Colours that a person gives to single bricks of the finished model. */
export class BricksPanel {
  readonly selected = new Set<number>();
  /** Bricks with a colour that a person chose. A new build does not keep these colours. */
  readonly painted = new Set<number>();
  private result: GenerationResult | undefined;
  private history: PieceColour[][] = [];
  private message = "";
  private readonly picker = make_colour_picker((colour) => this.paint(colour));
  private readonly same_colour = element<HTMLButtonElement>("select_same_colour");
  private readonly clear_button = element<HTMLButtonElement>("clear_bricks");
  private readonly undo_button = element<HTMLButtonElement>("undo_bricks");

  constructor(private readonly on_mark: () => void, private readonly on_paint: () => void) {
    element("brick_picker").append(this.picker);
    this.same_colour.addEventListener("click", () => {
      const { pieces } = this.result!.model;
      const wanted = new Set([...this.selected].map((id) => pieces[id].colour));
      pieces.forEach(({ colour }, id) => {
        if (wanted.has(colour)) this.selected.add(id);
      });
      this.mark();
    });
    this.clear_button.addEventListener("click", () => this.clear_selection());
    this.undo_button.addEventListener("click", () => {
      const before = this.history.pop();
      if (!before || !this.result) return;
      restore_colours(this.result, before);
      const still_painted = new Set(this.history.flat().map(([id]) => id));
      for (const [id] of before) if (!still_painted.has(id)) this.painted.delete(id);
      this.finish_change("");
    });
  }

  load(result: GenerationResult | undefined): void {
    this.result = result;
    this.selected.clear();
    this.painted.clear();
    this.history = [];
    this.message = "";
    this.draw();
  }

  toggle(piece: number): void {
    if (!this.selected.delete(piece)) this.selected.add(piece);
    this.mark();
  }

  clear_selection(): void {
    if (this.selected.size === 0) return;
    this.selected.clear();
    this.mark();
  }

  private mark(): void {
    this.message = "";
    this.draw();
    this.on_mark();
  }

  /** The bricks stay selected, so that a person can try another colour. */
  private paint(colour: number): void {
    if (!this.result || this.selected.size === 0) return;
    const { pieces } = this.result.model;
    const missing = [...this.selected].filter((id) => !is_available(pieces[id].part, colour)).length;
    const before = recolour_pieces(this.result, this.selected, colour);
    if (before.length > 0) this.history.push(before);
    // Old steps leave the list, but their bricks stay painted.
    if (this.history.length > most_undo_steps) this.history.shift();
    for (const [id] of before) this.painted.add(id);
    this.finish_change(missing > 0 ? `${missing} ${missing === 1 ? "brick keeps its" : "bricks keep their"} color, because LEGO does not make that part in ${colours[colour].name}.` : "");
  }

  private finish_change(message: string): void {
    this.message = message;
    this.draw();
    this.on_paint();
  }

  private draw(): void {
    const count = this.selected.size;
    const pieces = this.result?.model.pieces ?? [];
    element("brick_status").textContent = this.message || (count > 0 ? `${count.toLocaleString("en-US")} ${count === 1 ? "brick is" : "bricks are"} selected. Choose a color.` : "Select a brick in the 3D view.");
    const kinds = new Set([...this.selected].map((id) => pieces[id].part));
    this.picker.querySelectorAll("button").forEach((button, colour) => {
      button.disabled = ![...kinds].some((part) => is_available(part, colour));
    });
    this.same_colour.disabled = this.clear_button.disabled = count === 0;
    this.undo_button.disabled = this.history.length === 0;
  }
}
