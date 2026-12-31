import type { JointChoice } from "../core/rigs";
import type { Axis, JointKind, ModelJoint } from "../core/types";
import { travel_text } from "./book";

const kind_names: Record<JointKind, string> = {
  turntable: "Turntable (turns on a flat plate)",
  hinge: "Hinge (turns on a pin)",
  slide: "Slide (moves level)",
  lift: "Lift (moves up and down)",
};
const axes: Axis[] = ["x", "y", "z"];

function field(label: string, control: HTMLElement): HTMLLabelElement {
  const node = document.createElement("label");
  node.className = "field";
  node.append(label, control);
  return node;
}

function select(options: [string, string][], value: string, on_change: (value: string) => void): HTMLSelectElement {
  const node = document.createElement("select");
  node.append(...options.map(([key, name]) => new Option(name, key)));
  node.value = value;
  node.addEventListener("change", () => on_change(node.value));
  return node;
}

/** The list of joints, with an editor for each one. */
export class JointsPanel {
  private choices: JointChoice[] = [];
  private body_names: string[] = [];
  private tested: ModelJoint[] | undefined;
  private open_index = -1;

  constructor(private readonly list: HTMLElement, private readonly on_change: () => void) {}

  load(choices: JointChoice[], body_names: string[]): void {
    this.choices = choices;
    this.body_names = body_names;
    this.tested = undefined;
    this.open_index = -1;
    this.draw();
  }

  /** Show the tested travel of each joint. */
  rename_bodies(names: string[]): void {
    this.body_names = names;
    this.draw();
  }

  show_result(joints: ModelJoint[]): void {
    this.tested = joints;
    this.choices.forEach((choice, index) => {
      const status = this.list.querySelector(`[data-status="${index}"]`);
      if (status) status.textContent = this.status_of(choice);
    });
  }

  add(): void {
    const parent = -1;
    this.choices.push({ name: `Joint ${this.choices.length + 1}`, kind: "hinge", axis: "x", parent, bodies: [], is_on: true });
    this.open_index = this.choices.length - 1;
    this.draw();
  }

  private status_of({ name, is_on, bodies }: JointChoice): string {
    if (!is_on) return "Off";
    if (bodies.length === 0) return "Choose the parts that move";
    if (!this.tested) return "";
    const joint = this.tested.find((item) => item.name === name);
    return joint ? travel_text(joint) : "does not move at this size";
  }

  private changed(is_redraw = false): void {
    if (is_redraw) this.draw();
    this.on_change();
  }

  private draw(): void {
    this.list.replaceChildren(...this.choices.map((choice, index) => this.make_row(choice, index)));
  }

  private make_row(choice: JointChoice, index: number): HTMLElement {
    const row = document.createElement("li");
    const head = document.createElement("div");
    head.className = "joint_head";
    const label = document.createElement("label");
    label.className = "check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = choice.is_on;
    box.addEventListener("change", () => {
      choice.is_on = box.checked;
      this.changed(true);
    });
    const text = document.createElement("span");
    const status = document.createElement("small");
    status.dataset.status = String(index);
    status.textContent = this.status_of(choice);
    text.append(choice.name, status);
    label.append(box, text);
    const edit = document.createElement("button");
    const is_open = index === this.open_index;
    edit.type = "button";
    edit.textContent = is_open ? "Close" : "Edit";
    edit.setAttribute("aria-expanded", String(is_open));
    edit.setAttribute("aria-label", `${edit.textContent} ${choice.name}`);
    edit.addEventListener("click", () => {
      this.open_index = is_open ? -1 : index;
      this.draw();
    });
    head.append(label, edit);
    row.append(head);
    if (is_open) row.append(this.make_editor(choice, index));
    return row;
  }

  private make_editor(choice: JointChoice, index: number): HTMLElement {
    const editor = document.createElement("div");
    editor.className = "joint_editor";
    const name = document.createElement("input");
    name.type = "text";
    name.maxLength = 40;
    name.value = choice.name;
    name.addEventListener("change", () => {
      choice.name = name.value.trim() || `Joint ${index + 1}`;
      this.changed(true);
    });
    const pick = <Key extends "kind" | "axis">(key: Key) => (value: string) => {
      choice[key] = value as JointChoice[Key];
      this.changed();
    };
    const carriers: [string, string][] = [["-1", "Fixed part"], ...this.choices.slice(0, index).map(({ name: other }, at): [string, string] => [String(at), other])];
    const centres = document.createElement("div");
    centres.className = "row three";
    for (const axis of axes) {
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.placeholder = "auto";
      const value = choice.centre?.[axis];
      if (value !== undefined) input.value = String(value);
      input.addEventListener("change", () => {
        choice.centre = { ...choice.centre, [axis]: input.value === "" ? undefined : input.valueAsNumber };
        this.changed();
      });
      centres.append(field(`Centre ${axis.toUpperCase()}`, input));
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove joint";
    remove.addEventListener("click", () => {
      this.choices.splice(index, 1);
      for (const other of this.choices) {
        if (other.parent === index) other.parent = choice.parent;
        else if (other.parent > index) other.parent--;
      }
      this.open_index = -1;
      this.changed(true);
    });
    editor.append(
      field("Name", name),
      field("Type", select(Object.entries(kind_names), choice.kind, pick("kind"))),
      field("Axis in the file", select(axes.map((axis) => [axis, axis.toUpperCase()]), choice.axis, pick("axis"))),
      field("Carried by", select(carriers, String(choice.parent), (value) => {
        choice.parent = Number(value);
        this.changed();
      })),
      centres,
      this.make_body_list(choice),
      remove,
    );
    return editor;
  }

  private make_body_list(choice: JointChoice): HTMLElement {
    const group = document.createElement("fieldset");
    group.className = "bodies";
    const title = document.createElement("legend");
    title.textContent = "Parts that move";
    group.append(title);
    this.body_names.forEach((body_name, body) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = choice.bodies.includes(body);
      const owner = this.choices.find((other) => other !== choice && other.bodies.includes(body));
      box.addEventListener("change", () => {
        // A part belongs to one joint only.
        for (const other of this.choices) other.bodies = other.bodies.filter((item) => item !== body);
        if (box.checked) choice.bodies.push(body);
        this.changed();
      });
      label.append(box, `${body + 1}. ${body_name || "Part"}${owner ? ` (${owner.name})` : ""}`);
      group.append(label);
    });
    return group;
  }
}
