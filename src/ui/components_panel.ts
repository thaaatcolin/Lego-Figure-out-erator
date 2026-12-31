import type { ComponentInfo } from "../core/components";

import { same_shape, shape_signatures } from "../core/features";
import type { SceneGeometry } from "../core/types";

import type { Organisation } from "../input/project";

function control<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** The list of components of the source file. A person selects some of them and removes them from the build. */
export class ComponentsPanel {
  readonly selected = new Set<number>();
  removed: Set<number> = new Set();
  private rows: { row: HTMLElement; pick: HTMLButtonElement; restore: HTMLButtonElement }[] = [];
  private readonly list = document.createElement("ul");
  private readonly status = document.createElement("p");
  private readonly remove_button = document.createElement("button");
  private readonly restore_button = document.createElement("button");

  organisation: Organisation = { names: [], groups: [] };
  private scene?: SceneGeometry;
  private signatures?: ReturnType<typeof shape_signatures>;
  private readonly name = control<HTMLInputElement>("component_name");
  private readonly destination = control<HTMLSelectElement>("group_destination");
  private readonly message = control("organize_status");
  private readonly matches = document.createElement("button");

  constructor(panel: HTMLElement, private readonly on_mark: () => void, private readonly on_removed: () => void, private readonly on_rename: (names: string[]) => void) {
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
    buttons.id = "component_actions";
    this.matches.type = "button";
    this.matches.id = "match_components";
    this.matches.textContent = "Select matches";
    this.matches.addEventListener("click", () => this.select_matches());
    buttons.append(this.matches, this.remove_button, this.restore_button);
    panel.insertBefore(this.status, control("organize"));
    panel.insertBefore(this.list, control("organize"));
    panel.insertBefore(buttons, control("organize"));
    this.name.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (this.selected.size === 1) control("rename_component").click();
      }
    });
    this.destination.addEventListener("change", () => this.draw());
    control("rename_component").addEventListener("click", () => {
      if (!this.valid_name() || this.selected.size !== 1) return;
      this.organisation.names[[...this.selected][0]] = this.name.value.trim();
      this.name.value = "";
      this.render();
      this.message.textContent = "Component renamed.";
    });
    control("new_group").addEventListener("click", () => {
      if (!this.valid_name()) return;
      const index = this.organisation.groups.push({ name: this.name.value.trim(), members: [] }) - 1;
      this.name.value = "";
      this.move(index);
    });
    control("move_components").addEventListener("click", () => this.move(Number(this.destination.value)));
    control("rename_group").addEventListener("click", () => {
      if (!this.valid_name()) return;
      const index = Number(this.destination.value);
      this.organisation.groups[index].name = this.name.value.trim();
      this.name.value = "";
      this.render(index);
      this.message.textContent = "Group renamed.";
    });
    control("dissolve_group").addEventListener("click", () => {
      this.organisation.groups.splice(Number(this.destination.value), 1);
      this.render(-1);
      this.message.textContent = "Group removed. All its components are now ungrouped.";
    });
  }

  load(components: ComponentInfo[], removed: Set<number>, scene?: SceneGeometry): void {
    this.scene = scene;
    this.signatures = undefined;
    this.organisation = { names: components.map(c => c.name), groups: [] };
    this.name.value = this.message.textContent = "";
    control<HTMLDetailsElement>("organize").open = false;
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
    this.render(-1);
  }

  restore(organisation: Organisation, selected: number[]): void {
    this.organisation = organisation;
    this.selected.clear();
    for (const id of selected) if (this.rows[id] && !this.removed.has(id)) this.selected.add(id);
    this.render(-1);
    this.on_mark();
  }

  private valid_name(): boolean {
    if (this.name.value.trim()) return true;
    this.message.textContent = "Enter a name first.";
    this.name.focus();
    return false;
  }

  private move(index: number): void {
    const { groups } = this.organisation;
    for (const group of groups) group.members = group.members.filter(id => !this.selected.has(id));
    if (index >= 0) groups[index].members.push(...this.selected);
    this.render(index);
    this.message.textContent = this.selected.size ? "Moved " + this.selected.size + " to " + this.destination.selectedOptions[0].text + "." : "Group created.";
  }

  private render(destination = Number(this.destination.value)): void {
    const { names, groups } = this.organisation;
    this.on_rename(names);
    this.destination.replaceChildren(new Option("Ungrouped", "-1"), ...groups.map(({ name }, i) => new Option(name, String(i))));
    this.destination.value = String(destination);
    const grouped = new Set(groups.flatMap(g => g.members));
    this.rows.forEach(({ pick, restore, row }, i) => {
      pick.lastChild!.textContent = (i + 1) + ". " + names[i];
      restore.setAttribute("aria-label", "Restore " + names[i]);
      row.classList.toggle("in_group", grouped.has(i));
    });
    this.list.replaceChildren();
    const section = (name: string, members: number[], index: number) => {
      if (groups.length) {
        const title = document.createElement("li");
        title.className = "group";
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = name + " (" + members.length + ")";
        button.addEventListener("click", () => {
          const ids = members.filter(id => !this.removed.has(id));
          const unselect = ids.every(id => this.selected.has(id));
          for (const id of ids) {
            if (unselect) this.selected.delete(id);
            else this.selected.add(id);
          }
          this.destination.value = String(index);
          this.draw();
          this.on_mark();
        });
        title.append(button);
        this.list.append(title);
      }
      for (const id of members) this.list.append(this.rows[id].row);
    };
    groups.forEach(({ name, members }, i) => section(name, members, i));
    section("Ungrouped", this.rows.map((_, i) => i).filter(i => !grouped.has(i)), -1);
    this.draw();
  }

  private select_matches(): void {
    if (!this.scene || !this.selected.size) return;
    const { positions, part_ids } = this.scene;
    this.signatures ??= shape_signatures(positions, t => part_ids?.[t] ?? 0);
    const seeds = [...this.selected].map(id => this.signatures!.get(id)!);
    for (const [id, signature] of this.signatures) {
      if (!this.removed.has(id) && seeds.some(seed => same_shape(seed, signature))) this.selected.add(id);
    }
    this.draw();
    this.status.textContent = this.selected.size === seeds.length ? "No more matching bodies." : this.selected.size + " matching bodies selected, including mirrored copies.";
    this.on_mark();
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
    this.matches.disabled = count === 0 || count + this.removed.size >= this.rows.length;
    control<HTMLButtonElement>("rename_component").disabled = count !== 1;
    control<HTMLButtonElement>("move_components").disabled = count === 0 || !this.organisation.groups.length;
    control("manage_group").hidden = Number(this.destination.value) < 0;
    this.name.placeholder = count === 1 ? this.organisation.names[[...this.selected][0]] : "New group name";
    const is_everything = count > 0 && count + this.removed.size >= this.rows.length;
    this.remove_button.disabled = count === 0 || is_everything;
    this.remove_button.textContent = count > 0 ? `Remove (${count})` : "Remove";
    this.restore_button.disabled = this.removed.size === 0;
    this.status.textContent = is_everything
      ? "Keep at least one component."
      : count > 0 ? count + " selected. Remove excludes whole bodies. Material paint targets the largest surface on each." : "Select bodies here to group, rename or remove them.";
  }
}
