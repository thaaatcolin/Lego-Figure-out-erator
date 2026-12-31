import { colours } from "../core/catalog";

export function swatch(colour: number): HTMLElement {
  const node = document.createElement("i");
  node.className = "swatch";
  if (colours[colour].transparent) {
    node.classList.add("transparent");
    node.style.setProperty("--glass", `rgba(${colours[colour].rgb.join(",")},0.78)`);
  } else node.style.background = `rgb(${colours[colour].rgb.join(",")})`;
  return node;
}

/** One button for each catalog colour. */
export function make_colour_picker(on_pick: (colour: number) => void, current?: number, original?: number): HTMLElement {
  const wrapper = document.createElement("div");
  const tabs = document.createElement("div");
  tabs.className = "colour_tabs";
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Color family");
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
  for (const family of ["All", "Neutral", "Warm", "Cool", "Transparent"]) {
    const tab = document.createElement("button");
    tab.textContent = family;
    tab.type = "button";
    tab.setAttribute("aria-pressed", String(family === "All"));
    tab.addEventListener("click", () => {
      for (const other of tabs.children) other.setAttribute("aria-pressed", String(tab === other));
      picker.querySelectorAll("button").forEach((button, id) => {
        button.hidden = family !== "All" && colour_family(id) !== family;
      });
    });
    tabs.append(tab);
  }
  wrapper.append(tabs, picker);
  return wrapper;
}

export function colour_family(id: number): string {
  const { transparent, name } = colours[id];
  if (transparent) return "Transparent";
  if (/Black|White|Gray|Brown|Tan|Nougat/.test(name)) return "Neutral";
  return /Red|Pink|Orange|Yellow|Magenta|Coral/.test(name) && !name.includes("Green") ? "Warm" : "Cool";
}
