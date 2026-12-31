import { OrthographicCamera, Vector3, WebGLRenderer } from "three";
import { parts } from "../core/catalog";
import { group_transforms } from "../core/kinematics";
import { plate_height_mm } from "../core/types";
import type { BrickModel } from "../core/types";
import { motion_values, seconds_per_joint } from "./motion_panel";
import { BrickScene, model_bounds, orbit_model, overview_direction } from "./viewer";
import type { Film, ModelBounds } from "./viewer";

export interface FilmSettings {
  /** Length of the assembly in seconds. The finished model stays in view after that. */
  seconds: number;
  turns_camera: boolean;
}

const fall_seconds = 0.45;
const hold_seconds = 2;

/** The book builds these small subassemblies off the chassis. In a film of the
 * entire vehicle they enter as one unit, already on the bearing or rim. */
function wheel_units(model: BrickModel, order: number[]) {
  const first = new Map<number, number>();
  const end = new Map<number, number>();
  for (let i = 1; i < order.length; i++) {
    const piece = model.pieces[order[i]];
    if (piece.wheel_set === undefined || piece.mounted_on !== order[i-1]) continue;
    const kind = parts[piece.part].kind;
    if (kind !== "tyre" && kind !== "wheel_axle" && kind !== "wheel_bush") continue;
    const start = first.get(i-1) ?? i-1;
    first.set(i, start);
    for (let j = start; j < i; j++) end.set(j+1, i+1);
  }
  return { first, end };
}

/** A film of the build. Every moment has one picture, so the player and the video file show the same. */
export class Timelapse implements Film {
  private readonly bricks = new BrickScene();
  readonly camera = new OrthographicCamera();
  private readonly bounds: ModelBounds;
  private readonly drop_height: number;
  private readonly lid_height: number;
  private readonly units: ReturnType<typeof wheel_units>;
  private aspect = 16 / 9;
  private time = 0;
  private is_posed = false;

  constructor(private readonly model: BrickModel, private readonly order: number[], public settings: FilmSettings) {
    this.bricks.load(model);
    this.bricks.load_order(order);
    this.units = wheel_units(model, order);
    this.lid_height = model.pieces.some(p => p.section === "lid") ? Math.max(35, model.nz * plate_height_mm * 0.6) : 0;
    this.bounds = model_bounds(model, this.lid_height);
    this.drop_height = Math.max(40, this.bounds.radius * 0.5);
  }

  get scene() {
    return this.bricks.scene;
  }

  get duration(): number {
    return this.settings.seconds + hold_seconds + (this.model.joints.length + Number(this.lid_height > 0)) * seconds_per_joint;
  }

  set_aspect(aspect: number): void {
    this.aspect = aspect;
    this.set_time(this.time);
  }

  /** Go to a moment. Returns the number of pieces in place. */
  set_time(time: number): number {
    this.time = time;
    const { seconds, turns_camera } = this.settings;
    const count = this.order.length;
    const starts_until = Math.max(0.1, seconds - fall_seconds);
    const start_of = (position: number) => (starts_until * (this.units.first.get(position) ?? position)) / count;
    const count_at = (t: number) => {
      const n = Math.min(count, Math.max(0, Math.ceil((t / starts_until) * count)));
      return this.units.end.get(n) ?? n;
    };
    const visible = count_at(time);
    const landed = count_at(time - fall_seconds);
    const motion_time = time - seconds - hold_seconds / 2;
    const is_moving = this.model.joints.length > 0 && motion_time > 0 && motion_time < this.model.joints.length * seconds_per_joint;
    const lid_time = motion_time / seconds_per_joint - this.model.joints.length;
    const lifting = this.lid_height > 0 && lid_time > 0 && lid_time < 1;
    if (is_moving || lifting || this.is_posed) {
      this.bricks.lid_lift = lifting ? this.lid_height * Math.sin(Math.PI * lid_time) ** 2 : 0;
      this.bricks.set_pose(is_moving ? group_transforms(this.model.joints, motion_values(this.model.joints, motion_time)) : []);
      this.bricks.load_order(this.order);
      this.is_posed = is_moving || lifting;
    }
    this.bricks.show_first(visible, Math.min(landed, visible), (position) => {
      const share = Math.min(1, Math.max(0, (time - start_of(position)) / fall_seconds));
      return this.drop_height * (1 - share) ** 2;
    });
    // The camera ends at the usual view of the finished model.
    const share = Math.min(1, time / seconds);
    const angle = turns_camera ? 2 * Math.PI * (share - Math.sin(2 * Math.PI * share) / (4 * Math.PI) - 1) : 0;
    orbit_model(this.camera, this.bounds, overview_direction(this.model).applyAxisAngle(new Vector3(0, 0, 1), angle), this.aspect);
    return landed;
  }

  dispose(): void {
    this.bricks.dispose();
  }
}

export interface VideoOptions {
  title: string;
  width: number;
  height: number;
  background: string;
  on_progress: (fraction: number) => void;
  should_stop: () => boolean;
}

const frames_per_second = 30;

/** Draw every frame and encode the video in the browser. Returns undefined when the person stops it. */
export async function record_timelapse(film: Timelapse, { title, width, height, background, on_progress, should_stop }: VideoOptions): Promise<{ data: Blob; extension: "mp4" | "webm" } | undefined> {
  const { BufferTarget, CanvasSource, getFirstEncodableVideoCodec, Mp4OutputFormat, Output, WebMOutputFormat } = await import("mediabunny");
  const bitrate = 6_000_000;
  const codec = typeof VideoEncoder === "undefined" ? null : await getFirstEncodableVideoCodec(["avc", "vp9", "vp8", "av1"], { width, height, bitrate });
  if (!codec) throw new Error("This browser cannot make videos. Use the latest version of Chrome, Edge or Safari.");
  const extension = codec === "avc" ? "mp4" : "webm";
  const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height, false);
  renderer.setClearColor(background);
  const picture = document.createElement("canvas");
  [picture.width, picture.height] = [width, height];
  const context = picture.getContext("2d", { alpha: false })!;
  const output = new Output({ format: extension === "mp4" ? new Mp4OutputFormat() : new WebMOutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(picture, { codec, bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: frames_per_second });
  try {
    await output.start();
    film.set_aspect(width / height);
    const frames = Math.round(film.duration * frames_per_second);
    const text_size = Math.round(height / 24);
    for (let frame = 0; frame < frames; frame++) {
      if (should_stop()) {
        await output.cancel();
        return undefined;
      }
      const pieces = film.set_time(frame / frames_per_second);
      renderer.render(film.scene, film.camera);
      context.drawImage(renderer.domElement, 0, 0);
      context.fillStyle = "#10222e";
      context.font = `700 ${text_size}px Rubik, system-ui, sans-serif`;
      context.textAlign = "left";
      context.fillText(title.slice(0, 40), text_size, height - text_size);
      context.textAlign = "right";
      context.fillText(`${pieces.toLocaleString("en-US")} pieces`, width - text_size, height - text_size);
      await source.add(frame / frames_per_second, 1 / frames_per_second);
      if (frame % 5 === 4) {
        on_progress((frame + 1) / frames);
        // Let the browser draw the progress and handle the stop button.
        await new Promise((resolve) => setTimeout(resolve));
      }
    }
    await output.finalize();
    return { data: new Blob([output.target.buffer!], { type: extension === "mp4" ? "video/mp4" : "video/webm" }), extension };
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
