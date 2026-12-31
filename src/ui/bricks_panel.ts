import { colours, is_available } from "../core/catalog";
import { piece_key, recolour_pieces, replay_edits, restore_colours } from "../core/recolour";
import type { BrickEdits } from "../input/project";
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
  /** Reapply these colours only to matching pieces in a new build. */
  readonly painted = new Set<number>();
  private readonly carried = new Set<number>();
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
      for (const [id] of before) if (!still_painted.has(id) && !this.carried.has(id)) this.painted.delete(id);
      this.finish_change("");
    });
  }

  snapshot(): BrickEdits {
    const pieces = this.result?.model.pieces ?? [];
    return {
      selected: [...this.selected].map(id => piece_key(pieces[id])),
      painted: [...this.painted].map(id => [piece_key(pieces[id]), pieces[id].colour]),
    };
  }

  load(result: GenerationResult | undefined, edits?: BrickEdits): void {
    this.result = result;
    this.selected.clear();
    this.painted.clear();
    this.carried.clear();
    if (result && edits && (edits.selected.length || edits.painted.length)) {
      const { painted, selected, lost } = replay_edits(result, edits);
      for (const id of selected) this.selected.add(id);
      for (const [id] of painted) {
        this.painted.add(id);
        this.carried.add(id);
      }
      if (lost) result.notes.push(lost + " painted " + (lost === 1 ? "piece changed shape or position and lost its color." : "pieces changed shape or position and lost their colors."));
    }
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
    if (this.history.length > most_undo_steps) for (const [id] of this.history.shift()!) this.carried.add(id);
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
    this.picker.querySelectorAll<HTMLButtonElement>("button[data-colour]").forEach((button, colour) => {
      button.disabled = ![...kinds].some((part) => is_available(part, colour));
    });
    this.same_colour.disabled = this.clear_button.disabled = count === 0;
    this.undo_button.disabled = this.history.length === 0;
  }
}
