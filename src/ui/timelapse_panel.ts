import type { BrickModel } from "../core/types";
import { save_file } from "./save_file";
import { record_timelapse, Timelapse } from "./timelapse";
import type { Viewer } from "./viewer";

const video_size = { width: 1280, height: 720 };
const video_background = "#cbe6f5";

function element<Type extends HTMLElement>(id: string): Type {
  return document.getElementById(id) as Type;
}

/** Player for the film of the build, and the button that saves it as a video. */
export class TimelapsePanel {
  private film: Timelapse | undefined;
  private source: { model: BrickModel; order: number[] } | undefined;
  private time = 0;
  private frame = 0;
  private is_recording = false;
  private should_stop = false;
  private readonly play_button = element<HTMLButtonElement>("film_play");
  private readonly slider = element<HTMLInputElement>("film_slider");
  private readonly length = element<HTMLSelectElement>("film_length");
  private readonly turn = element<HTMLInputElement>("film_turn");
  private readonly save_button = element<HTMLButtonElement>("film_save");
  private readonly status = element("film_status");

  constructor(private readonly viewer: Viewer, private readonly title: () => string) {
    this.play_button.addEventListener("click", () => (this.frame ? this.pause() : this.play()));
    this.slider.addEventListener("input", () => {
      this.pause();
      this.go_to(this.slider.valueAsNumber * (this.film?.duration ?? 0));
    });
    for (const input of [this.length, this.turn]) {
      input.addEventListener("change", () => {
        if (!this.film) return;
        const share = this.time / this.film.duration;
        this.film.settings = this.settings;
        this.go_to(share * this.film.duration);
      });
    }
    this.save_button.addEventListener("click", () => {
      if (this.is_recording) this.should_stop = true;
      else void this.save();
    });
  }

  private get settings() {
    return { seconds: Number(this.length.value), turns_camera: this.turn.checked };
  }

  load(model: BrickModel, order: number[]): void {
    this.close();
    this.should_stop = true;
    this.source = { model, order };
    this.film?.dispose();
    this.film = undefined;
    this.time = 0;
    this.status.textContent = "";
  }

  open(): void {
    if (!this.source) return;
    this.film ??= new Timelapse(this.source.model, this.source.order, this.settings);
    this.viewer.show_film(this.film);
    this.go_to(this.time);
    if (this.time === 0 && !matchMedia("(prefers-reduced-motion: reduce)").matches) this.play();
  }

  close(): void {
    this.pause();
  }

  private go_to(time: number): void {
    const { film, source } = this;
    if (!film || !source) return;
    this.time = Math.min(film.duration, Math.max(0, time));
    const count = film.set_time(this.time);
    this.slider.value = String(this.time / film.duration);
    element("film_count").textContent = `${count.toLocaleString("en-US")} of ${source.order.length.toLocaleString("en-US")} pieces`;
    this.viewer.request_frame();
  }

  private play(): void {
    if (!this.film) return;
    if (this.time >= this.film.duration) this.time = 0;
    this.play_button.textContent = "Pause";
    let last = performance.now();
    const step = (now: number) => {
      this.go_to(this.time + (now - last) / 1000);
      last = now;
      if (this.time >= this.film!.duration) this.pause();
      else this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  private pause(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.play_button.textContent = "Play";
  }

  private async save(): Promise<void> {
    if (!this.source) return;
    this.pause();
    this.is_recording = true;
    this.should_stop = false;
    this.save_button.textContent = "Stop";
    const title = this.title();
    const film = new Timelapse(this.source.model, this.source.order, this.settings);
    try {
      const video = await record_timelapse(film, {
        ...video_size, title, background: video_background,
        on_progress: (fraction) => (this.status.textContent = `Making the video: ${Math.round(100 * fraction)}%`),
        should_stop: () => this.should_stop,
      });
      if (!video) this.status.textContent = "";
      else this.status.textContent = (await save_file(`${title}-timelapse.${video.extension}`, video.data)) === "saved" ? "Video saved." : "";
    } catch (error) {
      this.status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      film.dispose();
      this.is_recording = false;
      this.save_button.textContent = "Save video";
    }
  }
}
