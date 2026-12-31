import { crop_to_content, remove_background } from "../core/image_volume";
import { purchase_list } from "../core/inventory";
import type { DesignParameters, GenerationResult, Source } from "../core/types";
import { difference, profiles } from "./profiles";
import type { Angle, Profile, ProfileTarget } from "./profiles";

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export interface ComparisonBuild {
  result: GenerationResult;
  seconds: number;
}

function summary({ result, seconds }: ComparisonBuild, parameters: DesignParameters) {
  const stock = parameters.inventory.length > 0;
  const price = stock ? purchase_list(result.bom, parameters.inventory).cost : result.cost;
  const size = result.size_mm.map(Math.round).join(" × ") + " mm";
  return [result.model.pieces.length.toLocaleString() + " pcs", "$" + price.toFixed(2) + (stock ? " to buy" : " est."),
    result.stability.score + "/100 stability", size, seconds.toFixed(1) + " s"].join(" · ");
}

export class Comparison {
  private readonly angle = element<HTMLSelectElement>("compare_angle");
  private readonly mode = element<HTMLSelectElement>("compare_mode");
  private readonly reference = element<HTMLSelectElement>("compare_with");
  private readonly slider = element<HTMLInputElement>("compare_slider");
  private readonly canvas = element<HTMLCanvasElement>("compare_canvas");
  private readonly second = element<HTMLCanvasElement>("compare_second");
  private readonly frame = element("compare_images");
  private readonly divider = element("compare_divider");
  private pair?: { a: Profile; b: Profile; delta: ReturnType<typeof difference> };
  private details?: { source: Exclude<ProfileTarget, { type: "model" }>; build: ComparisonBuild; pin?: ComparisonBuild; parameters: DesignParameters };
  private left?: HTMLCanvasElement;
  private right?: HTMLCanvasElement;

  constructor() {
    this.reference.addEventListener("change", () => this.project());
    this.angle.addEventListener("change", () => this.project());
    this.mode.addEventListener("change", () => this.draw());
    this.slider.addEventListener("input", () => this.draw());
    const slide = (event: PointerEvent) => {
      if (this.mode.value !== "wipe") return;
      const box = this.canvas.getBoundingClientRect();
      this.slider.valueAsNumber = 100 * (event.clientX - box.left) / box.width;
      this.draw();
    };
    this.canvas.addEventListener("pointerdown", event => {
      this.canvas.setPointerCapture(event.pointerId);
      slide(event);
    });
    this.canvas.addEventListener("pointermove", event => {
      if (this.canvas.hasPointerCapture(event.pointerId)) slide(event);
    });
    new ResizeObserver(() => this.resize()).observe(this.frame);
  }

  reset(): void {
    this.pair = this.details = this.left = this.right = undefined;
    this.reference.value = "source";
    this.angle.value = "side";
    this.mode.value = "wipe";
    this.slider.value = "50";
  }

  use_pin(): void {
    this.reference.value = "pin";
  }

  controls(current: boolean, running: boolean, parameters: DesignParameters): void {
    const can_resize = parameters.sizing === "pieces" && !parameters.lock_height && !parameters.lock_width && !parameters.lock_depth;
    element<HTMLButtonElement>("pin_build").disabled = !current || running;
    element<HTMLButtonElement>("restore_build").disabled = running;
    element<HTMLButtonElement>("smaller_build").disabled = running || !can_resize || !current || parameters.target_pieces <= 20;
    element<HTMLButtonElement>("larger_build").disabled = running || !can_resize || !current || parameters.target_pieces >= 50000;
    element("compare_help").textContent = running ? "Generating the next layout…" : !current ? "Generate again to compare your changed settings."
      : !can_resize ? "Pin this build, then change the size or budget and generate again. Quick resizing needs an unlocked piece target."
      : "Pin a layout before changing the design. Fewer pieces and More detail pin the first build automatically and change the target by a factor of 1.5. Pins last until you open another source.";
  }

  show(input: Source, build: ComparisonBuild, pin: ComparisonBuild | undefined, parameters: DesignParameters): void {
    let source: Exclude<ProfileTarget, { type: "model" }>;
    if (input.type === "image") {
      const standing = parameters.image_mode === "standing";
      const image = crop_to_content(standing && parameters.remove_background ? remove_background(input.image) : input.image);
      source = { type: "image", image, standing };
      this.angle.value = "picture";
    } else {
      source = input;
      if (this.angle.value === "picture") this.angle.value = "side";
    }
    this.angle.disabled = source.type === "image";
    this.details = { source, build, pin, parameters };
    this.reference.options[1].disabled = !pin;
    if (!pin) this.reference.value = "source";
    element("restore_build").hidden = !pin;
    element("pin_build").textContent = pin ? "Replace pin" : "Pin this build";
    this.project();
  }

  private project(): void {
    if (!this.details) return;
    const { source, build, pin, parameters } = this.details;
    const previous = this.reference.value === "pin" ? pin : undefined;
    const targets: ProfileTarget[] = [source, { type: "model", model: build.result.model }];
    if (previous) targets.push({ type: "model", model: previous.result.model });
    const [src, b, other] = profiles(targets, this.angle.value as Angle);
    const a = other ?? src;
    const delta = difference(a,b);
    this.pair = { a, b, delta };
    this.left = this.copy(a);
    this.right = this.copy(b);
    this.canvas.width = this.second.width = a.width;
    this.canvas.height = this.second.height = a.height;
    element("compare_left").textContent = previous ? "Pinned build" : "Source";
    element("compare_stats_left").textContent = previous ? summary(previous, parameters) : source.type === "image" ?
      source.image.width + " × " + source.image.height + " px" : (source.scene.positions.length / 9).toLocaleString() + " triangles";
    element("compare_stats_right").textContent = summary(build, parameters);
    const pct = (share: number) => (share * 100).toFixed(1) + "%";
    const score = element("compare_score");
    if (previous) {
      const before = difference(src,a), now = difference(src,b);
      const diff = build.result.model.pieces.length - previous.result.model.pieces.length;
      score.textContent = "Against source · Outline " + pct(before.outline) + " → " + pct(now.outline) +
        " · Color " + pct(before.colour) + " → " + pct(now.colour) + " · " + (diff > 0 ? "+" : "") + diff.toLocaleString() + " pieces";
    } else {
      score.textContent = "Outline match " + pct(delta.outline) + " · Color match " + pct(delta.colour);
    }
    this.draw();
  }

  private copy(p: Profile): HTMLCanvasElement {
    const image = document.createElement("canvas");
    image.width = p.width;
    image.height = p.height;
    image.getContext("2d")!.putImageData(new ImageData(p.display as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), 0, 0);
    return image;
  }

  private resize(): void {
    if (!this.pair || !this.frame.clientWidth) return;
    const both = this.mode.value === "both";
    const { width, height } = this.pair.a;
    const w = Math.min((this.frame.clientWidth - (both ? 20 : 12)) / (both ? 2 : 1), (this.frame.clientHeight - 12) * width / height);
    for (const box of [this.canvas.parentElement!, this.second]) {
      box.style.width = w + "px";
      box.style.height = w * height / width + "px";
    }
  }

  private draw(): void {
    if (!this.pair || !this.left || !this.right) return;
    const { a: { width, height }, delta } = this.pair;
    const context = this.canvas.getContext("2d")!;
    const mode = this.mode.value;
    const percent = this.slider.valueAsNumber;
    this.divider.hidden = this.slider.hidden = mode !== "wipe";
    this.second.hidden = mode !== "both";
    element("compare_key").hidden = mode !== "difference";
    this.resize();
    context.clearRect(0,0,width,height);
    if (mode === "difference") {
      context.putImageData(new ImageData(delta.display, width, height), 0, 0);
    } else if (mode === "both") {
      context.drawImage(this.left,0,0);
      const other = this.second.getContext("2d")!;
      other.clearRect(0,0,width,height);
      other.drawImage(this.right,0,0);
    } else {
      this.divider.style.left = percent + "%";
      const split = Math.round(percent / 100 * width);
      if (split) context.drawImage(this.left,0,0,split,height,0,0,split,height);
      if (split < width) context.drawImage(this.right,split,0,width-split,height,split,0,width-split,height);
    }
  }
}
