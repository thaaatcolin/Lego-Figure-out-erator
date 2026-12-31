import { strFromU8, strToU8, unzlibSync, zlibSync } from "fflate";
import { colours, is_available, parts } from "../core/catalog";
import { default_parameters } from "../core/generate";
import { envelope_mm } from "../core/types";
import type { DesignParameters, RasterImage, SceneGeometry } from "../core/types";
import type { JointChoice } from "../core/rigs";
import type { UpAxis } from "./load_model";

export type OpenedFile = { name: string } & (
  | { type: "scene"; scene: SceneGeometry; up: UpAxis; turns: number; joints: JointChoice[]; removed: Set<number>; suggested?: readonly string[] }
  | { type: "image"; image: RasterImage }
);

export interface Organisation {
  names: string[];
  groups: { name: string; members: number[] }[];
}

export interface Selection {
  mode: "materials" | "components" | "faces";
  match: string;
  scope: boolean;
  angle: number;
  tolerance: number;
  components: number[];
  materials: number[];
  active_body?: number;
  seeds: number[];
  faces: Uint32Array;
}

export interface BrickEdits {
  painted: [string, number][];
  selected: string[];
}

export interface Project {
  file: OpenedFile;
  parameters: DesignParameters;
  unit: string;
  example_colours: boolean;
  previous_target?: number;
  custom_target?: boolean;
  organisation: Organisation;
  selection: Selection;
  edits: BrickEdits;
  built: boolean;
  page: number;
  view: string;
}

// A length-prefixed zlib stream contains one JSON manifest followed by binary arrays.
// Keep the source at full precision and rebuild the derived mesh, BOM and steps on load.
const limit = 384 * 1024 * 1024;
const magic = "FOE1";
const arrays = [Float32Array, Uint8Array, Int16Array, Uint16Array, Uint32Array, Uint8ClampedArray];

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("This project contains invalid or incomplete data.");
}

export function encode_project(project: Project): Uint8Array {
  const data: Uint8Array[] = [];
  const meta = strToU8(JSON.stringify({
    parts: parts.map(p => p.rebrickable),
    colours: colours.map(c => c.rebrickable),
    project,
  }, (key, value) => {
    if (key === "part_ids" || key === "part_names") return undefined;
    if (value instanceof Set) return [...value];
    if (!ArrayBuffer.isView(value)) return value;
    const type = arrays.findIndex(ctor => value instanceof ctor);
    check(type >= 0);
    data.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return { $array: type, bytes: value.byteLength };
  }));
  const length = data.reduce((n, block) => n + block.length, 4 + meta.length);
  if (length > limit) throw new Error("The editable source exceeds the 384 MB project limit.");
  const raw = new Uint8Array(length);
  new DataView(raw.buffer).setUint32(0, meta.length, true);
  raw.set(meta, 4);
  let offset = 4 + meta.length;
  for (const block of data) {
    raw.set(block, offset);
    offset += block.length;
  }
  const compressed = zlibSync(raw, { level: 4 });
  const file = new Uint8Array(8 + compressed.length);
  file.set(strToU8(magic));
  new DataView(file.buffer).setUint32(4, raw.length, true);
  file.set(compressed, 8);
  return file;
}

// fflate decompresses zlib without checking its trailing Adler-32.
function checksum(raw: Uint8Array): number {
  let a = 1, b = 0;
  for (let i = 0; i < raw.length; ) {
    const end = Math.min(i + 5552, raw.length);
    while (i < end) {
      a += raw[i++];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return b * 65536 + a;
}

export function decode_project(buffer: ArrayBuffer): Project {
  if (buffer.byteLength < 18 || strFromU8(new Uint8Array(buffer, 0, 4)) !== magic) throw new Error("Choose a Figure-out-erato project (.foe) saved by a compatible version.");
  const header = new DataView(buffer);
  const length = header.getUint32(4, true);
  check(length >= 4 && length <= limit);
  const raw = unzlibSync(new Uint8Array(buffer, 8), { out: new Uint8Array(length) });
  check(raw.length === length && checksum(raw) === header.getUint32(buffer.byteLength - 4));
  const end = 4 + new DataView(raw.buffer, raw.byteOffset).getUint32(0, true);
  check(end <= raw.length);
  let offset = end;
  const decoded = JSON.parse(strFromU8(raw.subarray(4, end)), (key, value) => {
    check(key !== "__proto__" && key !== "constructor" && key !== "prototype");
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "$array")) return value;
    check(index(value.$array, arrays.length) && integer(value.bytes, 0, length - offset));
    const ctor = arrays[value.$array];
    check(value.bytes % ctor.BYTES_PER_ELEMENT === 0);
    const block = raw.slice(offset, offset + value.bytes);
    offset += block.length;
    return new ctor(block.buffer);
  });
  check(offset === length);
  const project = decoded.project as Project;
  // A future catalog can append parts freely. Refuse a reordered palette rather than
  // silently changing the meaning of persisted paint and stock indices.
  check(Array.isArray(decoded.parts) && decoded.parts.every((id: string, i: number) => parts[i]?.rebrickable === id));
  check(Array.isArray(decoded.colours) && decoded.colours.every((id: number, i: number) => colours[i]?.rebrickable === id));
  validate(project);
  return project;
}

function integer(n: number, min: number, max: number): boolean {
  return Number.isSafeInteger(n) && n >= min && n <= max;
}

function index(n: number, count: number): boolean { return integer(n, 0, count - 1); }
function colour(n: number): boolean { return index(n, colours.length); }
function label(s: string): boolean { return typeof s === "string" && s.length <= 4096; }
function list<T>(xs: T[], valid: (x: T) => boolean): boolean { return Array.isArray(xs) && xs.every(valid); }

function validate_image({ width, height, data }: RasterImage): void {
  check(integer(width, 1, 65536) && integer(height, 1, 65536) && data instanceof Uint8ClampedArray && data.length === width * height * 4);
}

function validate_scene(file: OpenedFile & { type: "scene" }): void {
  const { scene: s, joints, up, turns, suggested } = file;
  check(["x","y","z","-x","-y","-z"].includes(up) && index(turns, 4));
  check(s.positions instanceof Float32Array && s.positions.every(Number.isFinite));
  const n = s.positions.length / 9;
  check(integer(n, 1, limit) && s.colours instanceof Uint8Array && s.colours.length === n * 9);
  check(s.uvs instanceof Float32Array && [0, 6 * n].includes(s.uvs.length) && s.uvs.every(Number.isFinite));
  check(typeof s.has_colour === "boolean" && Array.isArray(s.textures));
  s.textures.forEach(validate_image);
  check(s.texture_indices instanceof Int16Array && [0, n].includes(s.texture_indices.length));
  check(s.texture_indices.every(t => t === -1 || (s.uvs.length && index(t, s.textures.length))));
  check(s.paint === undefined || (s.paint instanceof Int16Array && s.paint.length === n && s.paint.every(c => c === -1 || colour(c))));
  check(s.detail === undefined || (s.detail instanceof Uint8Array && s.detail.length === n && s.detail.every(level => level <= 3)));
  check(s.face_ids === undefined || (s.face_ids instanceof Uint32Array && s.face_ids.length === n));
  check(!s.colour_names || Object.values(s.colour_names).every(label));
  const count = s.body_names?.length ?? 1;
  check(s.lid_id === undefined || index(s.lid_id,count));
  const body = (id: number) => index(id, count);
  check((s.body_names === undefined && s.body_ids === undefined) ||
    (integer(count, 1, 65536) && list(s.body_names!, label) && s.body_ids instanceof Uint16Array && s.body_ids.length === n && s.body_ids.every(body)));
  if (s.body_solids !== undefined) {
    check(list(s.body_solids, x => x === null || typeof x === "boolean") && s.body_solids.length === count);
    s.body_solids = s.body_solids.map(x => x ?? undefined);
  }
  s.part_names = s.body_names;
  s.part_ids = s.body_ids;
  check(!suggested || (Array.isArray(suggested) && suggested.every(name => colours.some(c => c.name === name))));
  check(Array.isArray(file.removed) && file.removed.every(body));
  file.removed = new Set(file.removed);
  check(file.removed.size < count);
  check(Array.isArray(joints) && joints.length <= 1024);
  joints.forEach((j, i) => {
    check(label(j.name) && typeof j.is_on === "boolean" && integer(j.parent, -1, i - 1) && list(j.bodies, body));
    check(["x","y","z"].includes(j.axis) && ["hinge","lift","turntable","slide"].includes(j.kind));
    check(j.centre === undefined || Object.values(j.centre).every(Number.isFinite));
  });
}

function validate_parameters(p: DesignParameters): void {
  for (const method of Object.keys(default_parameters) as (keyof DesignParameters)[]) {
    if (typeof default_parameters[method] === "boolean") check(typeof p[method] === "boolean");
  }
  check(["pieces","size","cost"].includes(p.sizing) && ["bricks","bricks_and_plates"].includes(p.piece_style));
  check(["full","reduced","common"].includes(p.colour_mode) && ["balanced","strong"].includes(p.stability));
  p.preferred_tyre ??= "";
  check(p.preferred_tyre === "" || parts.some(part => part.kind === "tyre" && part.rebrickable === p.preferred_tyre));
  check(["mosaic","relief","standing"].includes(p.image_mode) && ["auto","always","never"].includes(p.base_plate));
  check([p.max_width_mm,p.max_depth_mm,p.max_height_mm].every(v => Number.isFinite(v) && v > 0 && v <= envelope_mm + 1e-6));
  check(integer(p.target_pieces, 20, 50000) && Number.isFinite(p.max_cost) && p.max_cost >= 2 && p.max_cost <= 20000);
  check(integer(p.shell_studs, 1, 6) && integer(p.colour_count, 1, 20) && integer(p.image_depth_studs, 1, 24));
  check(integer(p.pieces_per_step, 0, 50) && Number.isSafeInteger(p.seed) && colour(p.base_colour));
  check(list(p.colour_swaps, row => row.length === 2 && list(row, colour)));
  check(list(p.inventory, row => Array.isArray(row) && row.length === 3 && index(row[0], parts.length) && colour(row[1]) && is_available(row[0], row[1]) && integer(row[2], 1, 1000000)));
  p.joints = []; // Recompute from the saved choices and orientation.
}

function validate(p: Project): void {
  const { file, selection: sel, organisation, edits } = p;
  check(label(file.name) && (file.type === "image" || file.type === "scene"));
  if (file.type === "scene") validate_scene(file);
  else validate_image(file.image);
  const count = file.type === "image" ? 0 : (file.scene.body_names?.length ?? 1);
  const triangles = file.type === "scene" ? file.scene.positions.length / 9 : 0;
  const body = (id: number) => index(id, count);
  check(list(organisation.names, label) && organisation.names.length === count);
  check(list(organisation.groups, g => label(g.name) && list(g.members, body)));
  const all = organisation.groups.flatMap(g => g.members);
  check(new Set(all).size === all.length);
  check(["materials","components","faces"].includes(sel.mode) && ["single","smooth","plane","shape","colour"].includes(sel.match));
  check(typeof sel.scope === "boolean" && integer(sel.angle, 1, 60) && integer(sel.tolerance, 0, 20));
  check(list(sel.components, body) && (sel.active_body === undefined || body(sel.active_body)));
  check(list(sel.seeds, t => index(t, triangles)) && list(sel.materials, id => index(id, 65536)));
  check(sel.faces instanceof Uint32Array && sel.faces.every(t => index(t, triangles)));
  check(["in","mm","studs"].includes(p.unit) && typeof p.built === "boolean" && typeof p.example_colours === "boolean");
  check((p.previous_target === undefined || integer(p.previous_target,20,50000)) &&
    (p.custom_target === undefined || typeof p.custom_target === "boolean"));
  check(["source","model","steps","film","parts","compare"].includes(p.view) && integer(p.page, 0, 10000000));
  check(list(edits.selected, label) && list(edits.painted, row => Array.isArray(row) && label(row[0]) && colour(row[1])));
  validate_parameters(p.parameters);
}
