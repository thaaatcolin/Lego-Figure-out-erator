import { colours } from "../core/catalog";

export function swatch(colour: number): HTMLElement {
  const node = document.createElement("i");
  node.className = "swatch";
  node.style.background = `rgb(${colours[colour].rgb.join(",")})`;
  return node;
}

/** One button for each catalog colour. */
export function make_colour_picker(on_pick: (colour: number) => void, current?: number, original?: number): HTMLElement {
  const picker = document.createElement("div");
  picker.className = "colour_picker";
  picker.append(
    ...colours.map(({ name }, index) => {
      const choice = document.createElement("button");
      choice.type = "button";
      choice.title = index === original ? `${name} (original)` : name;
      choice.dataset.colour = String(index);
      choice.setAttribute("aria-label", choice.title);
      if (current !== undefined) choice.setAttribute("aria-pressed", String(index === current));
      choice.append(swatch(index));
      choice.addEventListener("click", () => on_pick(index));
      return choice;
    }),
  );
  return picker;
}
