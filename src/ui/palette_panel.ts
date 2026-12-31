import { colours } from "../core/catalog";
import type { PaletteEntry } from "../core/types";

type SwapHandler = (source: number, target: number) => void;

function swatch(colour: number): HTMLElement {
  const node = document.createElement("i");
  node.className = "swatch";
  node.style.background = `rgb(${colours[colour].rgb.join(",")})`;
  return node;
}

/** The colours of the current build. A person can pick another colour for each one. */
export class PalettePanel {
  private open_source: number | undefined;
  private entries: PaletteEntry[] = [];

  constructor(private readonly list: HTMLElement, private readonly on_swap: SwapHandler) {}

  show(entries: PaletteEntry[]): void {
    this.entries = entries;
    if (!entries.some(({ source }) => source === this.open_source)) this.open_source = undefined;
    this.draw();
  }

  private draw(): void {
    this.list.replaceChildren(...this.entries.map((entry) => this.make_row(entry)));
  }

  private make_row({ source, colour, pieces }: PaletteEntry): HTMLElement {
    const row = document.createElement("li");
    const button = document.createElement("button");
    const is_open = source === this.open_source;
    button.type = "button";
    button.className = "palette_colour";
    button.dataset.source = String(source);
    button.setAttribute("aria-expanded", String(is_open));
    button.setAttribute("aria-label", `Change ${colours[colour].name}, ${pieces} pieces`);
    const name = document.createElement("span");
    name.textContent = colours[colour].name;
    if (colour !== source) {
      const was = document.createElement("small");
      was.textContent = `was ${colours[source].name}`;
      name.append(was);
    }
    const count = document.createElement("span");
    count.className = "number";
    count.textContent = String(pieces);
    button.append(swatch(colour), name, count);
    button.addEventListener("click", () => {
      this.open_source = is_open ? undefined : source;
      this.draw();
      this.list.querySelector<HTMLElement>(`[data-source="${source}"]`)?.focus();
    });
    row.append(button);
    if (is_open) row.append(this.make_picker(source, colour));
    return row;
  }

  private make_picker(source: number, current: number): HTMLElement {
    const picker = document.createElement("div");
    picker.className = "colour_picker";
    picker.append(
      ...colours.map(({ name }, index) => {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.title = index === source ? `${name} (original)` : name;
        choice.dataset.colour = String(index);
        choice.setAttribute("aria-label", choice.title);
        choice.setAttribute("aria-pressed", String(index === current));
        choice.append(swatch(index));
        choice.addEventListener("click", () => {
          this.open_source = undefined;
          this.on_swap(source, index);
        });
        return choice;
      }),
    );
    return picker;
  }
}
