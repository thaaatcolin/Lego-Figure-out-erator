import type { ComponentInfo } from "../core/components";

/** The list of components of the source file. A person selects some of them and removes them from the build. */
export class ComponentsPanel {
  readonly selected = new Set<number>();
  removed: Set<number> = new Set();
  private rows: { row: HTMLElement; pick: HTMLButtonElement; restore: HTMLButtonElement }[] = [];
  private readonly list = document.createElement("ul");
  private readonly status = document.createElement("p");
  private readonly remove_button = document.createElement("button");
  private readonly restore_button = document.createElement("button");

  constructor(panel: HTMLElement, private readonly on_mark: () => void, private readonly on_removed: () => void) {
    const buttons = document.createElement("div");
    buttons.className = "row";
    this.remove_button.type = this.restore_button.type = "button";
    this.remove_button.id = "remove_components";
    this.restore_button.id = "restore_components";
    this.restore_button.textContent = "Restore all";
    this.remove_button.addEventListener("click", () => this.remove_selected());
    this.restore_button.addEventListener("click", () => {
      this.removed.clear();
      this.changed();
    });
    this.status.className = "hint";
    this.status.setAttribute("role", "status");
    this.list.id = "components";
    buttons.append(this.remove_button, this.restore_button);
    panel.append(this.status, this.list, buttons);
  }

  load(components: ComponentInfo[], removed: Set<number>): void {
    this.selected.clear();
    this.removed = removed;
    this.rows = components.map(({ name, rgb }, component) => {
      const row = document.createElement("li");
      const pick = document.createElement("button");
      const restore = document.createElement("button");
      pick.type = restore.type = "button";
      pick.className = "pick";
      const swatch = document.createElement("i");
      swatch.style.background = `rgb(${rgb.join(",")})`;
      pick.append(swatch, `${component + 1}. ${name}`);
      pick.addEventListener("click", () => this.toggle(component));
      restore.textContent = "Restore";
      restore.setAttribute("aria-label", `Restore ${name}`);
      restore.addEventListener("click", () => {
        this.removed.delete(component);
        this.changed();
      });
      row.append(pick, restore);
      return { row, pick, restore };
    });
    this.list.replaceChildren(...this.rows.map(({ row }) => row));
    this.draw();
  }

  update_colours(components: ComponentInfo[]): void {
    components.forEach(({ rgb }, index) => {
      this.rows[index].pick.querySelector("i")!.style.background = `rgb(${rgb.join(",")})`;
    });
  }

  toggle(component: number): void {
    if (this.removed.has(component)) return;
    if (!this.selected.delete(component)) this.selected.add(component);
    this.draw();
    this.rows[component].row.scrollIntoView({ block: "nearest" });
    this.on_mark();
  }

  clear_selection(): void {
    if (this.selected.size === 0) return;
    this.selected.clear();
    this.draw();
    this.on_mark();
  }

  remove_selected(): void {
    if (this.selected.size === 0 || this.selected.size + this.removed.size >= this.rows.length) return;
    for (const component of this.selected) this.removed.add(component);
    this.selected.clear();
    this.changed();
  }

  private changed(): void {
    this.draw();
    this.on_mark();
    this.on_removed();
  }

  private draw(): void {
    this.rows.forEach(({ row, pick, restore }, component) => {
      const is_removed = this.removed.has(component);
      row.classList.toggle("removed", is_removed);
      pick.disabled = is_removed;
      pick.setAttribute("aria-pressed", String(this.selected.has(component)));
      restore.hidden = !is_removed;
    });
    const count = this.selected.size;
    const is_everything = count > 0 && count + this.removed.size >= this.rows.length;
    this.remove_button.disabled = count === 0 || is_everything;
    this.remove_button.textContent = count > 0 ? `Remove (${count})` : "Remove";
    this.restore_button.disabled = this.removed.size === 0;
    this.status.textContent = is_everything
      ? "Keep at least one component."
      : count > 0 ? "Remove deletes whole bodies. Use Faces to paint a surface." : "Select whole bodies here or in the 3D view.";
  }
}
