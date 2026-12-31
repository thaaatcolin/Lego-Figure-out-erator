import { colours } from "../core/catalog";
import { ColourMatcher } from "../core/colour_match";
import { plate_height_mm, stud_pitch_mm } from "../core/types";
import type { BrickModel, Piece, RasterImage, SceneGeometry } from "../core/types";
import { sample_colour, scene_bounds } from "../core/voxelize";
import { geometry_key, make_part_geometry } from "./part_geometry";

export type ProfileTarget =
  | { type: "scene"; scene: SceneGeometry }
  | { type: "image"; image: RasterImage; standing: boolean }
  | { type: "model"; model: BrickModel };
export type Angle = "side" | "opposite" | "end" | "top" | "picture";
export interface Profile {
  width: number;
  height: number;
  rgb: Int32Array;
  display: Uint8ClampedArray;
}

const pitch = [stud_pitch_mm, stud_pitch_mm, plate_height_mm];
const black = -1; // Empty pixel, distinct from RGB 0.
const packed = (rgb: number[]) => (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
const cache = new Map<string, Float32Array>();

function profile_geometry(p: Piece) {
  const key = geometry_key(p);
  const saved = cache.get(key);
  if (saved) return saved;
  const { surface, edges } = make_part_geometry(p, 10, false, false);
  // Suppress cosmetic seams at the stud lattice, preserving curves, bevels, apertures and slopes.
  const triangles = Float32Array.from(surface.attributes.position.array, (v, i) => {
    const step = pitch[i % 3], near = Math.round(v / step) * step;
    return Math.abs(v - near) < 0.11 ? near : v;
  });
  surface.dispose();
  edges.dispose();
  cache.set(key, triangles);
  return triangles;
}

function bounds(target: ProfileTarget) {
  const min = [0, 0, 0];
  if (target.type === "scene") return scene_bounds(target.scene);
  if (target.type === "model") {
    const { nx, ny, nz } = target.model;
    return { min, size: [nx * pitch[0], ny * pitch[1], nz * pitch[2]] };
  }
  const { width, height } = target.image;
  return { min, size: target.standing ? [width, 0, height] : [width, height, 0] };
}

/** Aligned orthographic profiles of the source and one or more builds.
 * Match the longest dimension uniformly. Never stretch a short or wide model to the source. */
export function profiles(targets: ProfileTarget[], angle: Angle, resolution = 960): Profile[] {
  const boxes = targets.map(bounds);
  const picture = targets[0].type === "image";
  const flat = targets[0].type === "image" && !targets[0].standing;
  const long = boxes[0].size[0] >= boxes[0].size[1] ? 0 : 1;
  const top = angle === "top" || flat;
  const x = picture ? 0 : angle === "end" ? 1 - long : long;
  const y = top ? 1 - x : 2;
  const z = 3 - x - y;
  const sx = angle === "opposite" ? -1 : 1;
  const sy = top && x === 1 ? 1 : -1;
  const sz = top ? 1 : (x === 0 ? -sx : sx);
  const max = boxes.map(({ size }) => Math.max(...size) || 1);
  const extent = (axis: number) => Math.max(...boxes.map(({ size }, i) => size[axis] / max[i]));
  const scale = resolution / Math.max(extent(x), extent(y), 0.08);
  const width = 2 * Math.ceil(scale * extent(x) / 2 + resolution * 0.035);
  const height = 2 * Math.ceil(scale * extent(y) / 2 + resolution * 0.035);
  return targets.map((target, index) => {
    const rgb = new Int32Array(width * height).fill(black);
    const depth = new Float32Array(rgb.length).fill(-Infinity);
    const faces = new Int32Array(rgb.length).fill(-1);
    const light = new Float32Array(rgb.length).fill(1);
    const { min, size } = boxes[index];
    const step = scale / max[index], fx = sx * step, fy = sy * step;
    const ox = width / 2 - (min[x] + size[x] / 2) * fx;
    const oy = top ? height / 2 - (min[y] + size[y] / 2) * fy : height - resolution * 0.035 - min[y] * fy;
    const scene = target.type === "scene" ? target.scene : undefined;
    function render(t: Float32Array, base: number[], id: number, colour: number) {
      const tx = ox + fx * base[x], ty = oy + fy * base[y];
      for (let k = 0; k < t.length; k += 9) {
        const ax = tx + fx * t[k+x], ay = ty + fy * t[k+y];
        const bx = fx * (t[k+x+3] - t[k+x]), by = fy * (t[k+y+3] - t[k+y]);
        const cx = fx * (t[k+x+6] - t[k+x]), cy = fy * (t[k+y+6] - t[k+y]);
        const det = bx * cy - cx * by;
        if (Math.abs(det) < 1e-9) continue;
        const left = Math.max(0, Math.ceil(ax + Math.min(0,bx,cx) - 0.5));
        const right = Math.min(width - 1, Math.floor(ax + Math.max(0,bx,cx) - 0.5));
        const low = Math.max(0, Math.ceil(ay + Math.min(0,by,cy) - 0.5));
        const high = Math.min(height - 1, Math.floor(ay + Math.max(0,by,cy) - 0.5));
        const a = (base[z] + t[k+z]) * sz, b = (t[k+z+3] - t[k+z]) * sz, c = (t[k+z+6] - t[k+z]) * sz;
        const dx = step * (b * cy - c * by) / det, dy = step * (c * bx - b * cx) / det;
        const shade = 0.98 + 0.27 * (dx * 0.35 + dy * 0.8) / Math.sqrt(1 + dx*dx + dy*dy);
        const paint = scene?.paint?.[k / 9] ?? -1;
        const fixed = paint >= 0 ? packed(colours[paint].rgb) : colour;
        for (let row = low; row <= high; row++) for (let col = left; col <= right; col++) {
          const u = ((col + 0.5 - ax)*cy - (row + 0.5 - ay)*cx) / det;
          const v = ((row + 0.5 - ay)*bx - (col + 0.5 - ax)*by) / det;
          if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) continue;
          const pos = row * width + col, at = a + u * b + v * c;
          if (at < depth[pos]) continue;
          depth[pos] = at;
          rgb[pos] = fixed >= 0 ? fixed : packed(sample_colour(scene!, k / 9, u, v));
          light[pos] = shade;
          faces[pos] = id;
        }
      }
    }
    if (target.type === "scene") render(target.scene.positions, [0,0,0], 0, -1);
    if (target.type === "model") target.model.pieces.forEach((p, i) =>
      render(profile_geometry(p), [p.x * pitch[0], p.y * pitch[1], p.z * pitch[2]], i, packed(colours[p.colour].rgb)));
    if (target.type === "image") {
      const im = target.image;
      for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
        const px = Math.floor((i + 0.5 - ox) / fx);
        // Model axes rise from the bottom. Raster rows start at the top.
        const py = Math.floor(im.height - (j + 0.5 - oy) / fy);
        if (px < 0 || px >= im.width || py < 0 || py >= im.height) continue;
        const k = 4 * (py*im.width + px);
        if (im.data[k+3] >= 128) rgb[j*width+i] = im.data[k]*65536 + im.data[k+1]*256 + im.data[k+2];
      }
    }
    const display = new Uint8ClampedArray(4 * rgb.length);
    for (let i = 0; i < rgb.length; i++) {
      if (rgb[i] < 0) continue;
      const seam = target.type === "model" && (faces[i] !== faces[i-1] || faces[i] !== faces[i-width]);
      const factor = seam ? 0.63 : light[i];
      for (let c = 0; c < 3; c++) {
        const value = (rgb[i] >> (16 - 8*c)) & 255;
        display[4*i+c] = seam && value < 55 ? value + 35 : factor * value;
      }
      display[4*i+3] = 255;
    }
    return { width, height, rgb, display };
  });
}

const matcher = new ColourMatcher(colours.map((_, i) => i));
export function difference(a: Profile, b: Profile) {
  const display = new Uint8ClampedArray(a.display.length);
  let intersection = 0, extra = 0, missing = 0, same = 0;
  const map = new Map<number,number>();
  const match = (rgb: number) => {
    let id = map.get(rgb);
    if (id === undefined) {
      id = matcher.match(rgb >> 16, (rgb >> 8) & 255, rgb & 255);
      map.set(rgb, id);
    }
    return id;
  };
  for (let i = 0; i < a.rgb.length; i++) {
    const left = a.rgb[i], right = b.rgb[i];
    if (left < 0 && right < 0) continue;
    if (left < 0) {
      extra++;
      display.set([0,111,170,255], i*4);
    } else if (right < 0) {
      missing++;
      display.set([205,43,86,255], i*4);
    } else {
      intersection++;
      if (match(left) === match(right)) same++;
      const grey = 130 + ((right >> 16) + 2*((right >> 8) & 255) + (right & 255)) / 10;
      display[4*i] = grey;
      display[4*i+1] = grey + 5;
      display[4*i+2] = grey + 10;
      display[4*i+3] = 255;
    }
  }
  return {
    display, missing, extra, intersection,
    outline: intersection / (intersection + missing + extra || 1),
    colour: same / (intersection || 1),
  };
}
