import { CollisionTest } from "../core/joint_test";
import { is_rotation } from "../core/kinematics";
import type { BrickModel, ModelJoint } from "../core/types";

export const seconds_per_joint = 3.2;

/** Position of every joint when they move one after the other. The motion repeats. */
export function motion_values(joints: ModelJoint[], seconds: number): number[] {
  const time = seconds / seconds_per_joint;
  const active = Math.floor(time) % joints.length;
  return joints.map(({ low, high }, index) => (index === active ? motion_at(time % 1, low, high) : 0));
}

/** Sliders that move the joints of the finished model. */
export class MotionPanel {
  private joints: ModelJoint[] = [];
  private values: number[] = [];
  private collisions: CollisionTest | undefined;
  private frame = 0;
  private readonly list = document.createElement("div");
  private readonly warning = document.createElement("p");
  private readonly play_button = document.createElement("button");

  constructor(panel: HTMLElement, private readonly on_pose: (values: number[]) => void) {
    const buttons = document.createElement("div");
    buttons.className = "motion_buttons";
    const rest = document.createElement("button");
    this.play_button.type = rest.type = "button";
    this.play_button.id = "play_motion";
    rest.textContent = "Rest position";
    rest.addEventListener("click", () => {
      this.stop();
      this.set_values(this.joints.map(() => 0));
    });
    this.play_button.addEventListener("click", () => (this.frame ? this.stop() : this.play()));
    this.warning.setAttribute("role", "status");
    this.list.className = "motion_list";
    buttons.append(this.play_button, rest, this.warning);
    panel.append(this.list, buttons);
    this.stop();
  }

  get has_joints(): boolean {
    return this.joints.length > 0;
  }

  load(model: BrickModel): void {
    this.stop();
    this.joints = model.joints;
    this.values = model.joints.map(() => 0);
    this.collisions = this.has_joints ? new CollisionTest(model) : undefined;
    this.warning.textContent = "";
    this.list.replaceChildren(
      ...model.joints.map((joint, index) => {
        const row = document.createElement("label");
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = String(joint.low);
        slider.max = String(joint.high);
        slider.step = "any";
        slider.value = "0";
        slider.disabled = joint.low === joint.high;
        slider.addEventListener("input", () => {
          this.stop();
          this.values[index] = slider.valueAsNumber;
          this.show_values();
        });
        const name = document.createElement("span");
        name.textContent = joint.name;
        row.append(name, slider, document.createElement("output"));
        return row;
      }),
    );
    this.write_values();
  }

  /** Stop the movement and go back to the rest position. */
  reset(): void {
    this.stop();
    if (this.values.some((value) => value !== 0)) this.set_values(this.joints.map(() => 0));
  }

  private set_values(values: number[]): void {
    this.values = values;
    this.show_values();
  }

  private show_values(): void {
    this.write_values();
    this.warning.textContent = this.collisions?.hits(this.values) ? "Pieces touch in this position." : "";
    this.on_pose(this.values);
  }

  private write_values(): void {
    [...this.list.children].forEach((row, index) => {
      const slider = row.querySelector("input")!;
      if (slider.valueAsNumber !== this.values[index]) slider.value = String(this.values[index]);
      row.querySelector("output")!.textContent = `${Math.round(this.values[index])}${is_rotation(this.joints[index].kind) ? "°" : " mm"}`;
    });
  }

  /** Move one joint after the other through its tested travel. */
  private play(): void {
    const start = performance.now();
    this.play_button.textContent = "Stop";
    const step = (now: number) => {
      this.set_values(motion_values(this.joints, (now - start) / 1000));
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  private stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.play_button.textContent = "Play the motion";
  }
}

/** Rest, then the high end, then the low end, then rest again. */
function motion_at(phase: number, low: number, high: number): number {
  const total = 2 * (high - low);
  if (total === 0) return 0;
  const eased = phase - Math.sin(2 * Math.PI * phase) / (2 * Math.PI);
  const distance = eased * total;
  if (distance <= high) return distance;
  if (distance <= high + (high - low)) return 2 * high - distance;
  return distance - total;
}
