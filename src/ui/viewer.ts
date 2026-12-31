import {
  Color, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, LineSegments,
  Matrix4, MeshLambertMaterial, OrthographicCamera, Raycaster, Scene, ShaderMaterial, Sphere, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { colours, parts } from "../core/catalog";
import { equipment, hardware_bounds } from "../core/wheel_parts";
import { group_transforms, transform_point } from "../core/kinematics";
import type { Transform } from "../core/kinematics";
import { view_directions } from "../core/sequence";
import { plate_height_mm, stud_pitch_mm } from "../core/types";
import type { BrickModel, Piece } from "../core/types";
import { add_lights } from "./lights";
import { geometry_key, make_part_geometry } from "./part_geometry";
import { SourceScene } from "./source_scene";
import type { SourcePlace } from "./source_scene";

interface PartBatch {
  mesh: InstancedMesh;
  edges: LineSegments<InstancedBufferGeometry, ShaderMaterial>;
  edge_colours: InstancedBufferAttribute;
  /** Rows of the 3 x 4 placement matrix. */
  edge_rows: InstancedBufferAttribute[];
  /** The piece in each slot. */
  ids: Int32Array;
}

/** How a piece looks in one picture. */
interface PieceLook {
  is_new: boolean;
  is_faded: boolean;
  /** Height above its final place in millimetres. */
  lift: number;
}

/** From this number of pieces, the studs get a simple shape. */
const simple_studs_from = 4000;
const plain_studs_from = 30000;

const camera_climb = Math.tan((35 * Math.PI) / 180) * Math.SQRT2;
const highlight_colour: [number, number, number] = [1, 0.05, 0.25];
/** For new pieces that are red themselves. */
const highlight_on_red: [number, number, number] = [0, 0.35, 1];
const faded_mix = new Color("#ffffff");

/** Outlines fade when a stud covers only a few pixels. Otherwise they turn a very large model black. */
const edge_material = new ShaderMaterial({
  transparent: true,
  vertexShader: `
    attribute vec4 row_x;
    attribute vec4 row_y;
    attribute vec4 row_z;
    attribute vec3 edge_colour;
    varying vec3 line_colour;
    varying float line_opacity;
    void main() {
      line_colour = edge_colour;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(dot(row_x, vec4(position, 1.0)), dot(row_y, vec4(position, 1.0)), dot(row_z, vec4(position, 1.0)), 1.0);
      float stud_pixels = 8.0 * projectionMatrix[1][1] * 350.0 / gl_Position.w;
      line_opacity = clamp((stud_pixels - 1.5) / 4.0, 0.0, 1.0);
      gl_Position.z -= 0.00012 * gl_Position.w;
    }`,
  fragmentShader: `
    varying vec3 line_colour;
    varying float line_opacity;
    void main() { gl_FragColor = vec4(line_colour, line_opacity); }`,
});

/** Draws any subset of a brick model. One draw call per part shape. */
export class BrickScene {
  readonly scene = new Scene();
  private batches = new Map<string, PartBatch>();
  private model: BrickModel | undefined;
  /** Placement of each group. Empty at rest. */
  private pose: Transform[] = [];
  /** Colours that a person chose after the last build. */
  private colour_preview = new Map<number, number>();
  /** Pieces with a colour of their own. A colour preview does not change them. */
  painted: ReadonlySet<number> = new Set();
  /** Slots of the pieces for `show_first`: batch and place for each position in the order. */
  private order: { ids: number[]; keys: string[]; slots: Int32Array; per_batch: Map<string, number[]> } | undefined;
  private lifted: number[] = [];
  lid_lift = 0;

  constructor() {
    add_lights(this.scene);
  }

  load(model: BrickModel): void {
    this.dispose();
    this.model = model;
    this.pose = [];
    this.lid_lift = 0;
    this.order = undefined;
    this.colour_preview.clear();
    const groups = new Map<string, Piece[]>();
    for (const piece of model.pieces) {
      const key = geometry_key(piece);
      const members = groups.get(key);
      if (members) members.push(piece);
      else groups.set(key, [piece]);
    }
    const stud_segments = model.pieces.length > plain_studs_from ? 6 : model.pieces.length > simple_studs_from ? 8 : 16;
    for (const [key, members] of groups) {
      const { surface, edges } = make_part_geometry(members[0], stud_segments, model.pieces.length <= plain_studs_from);
      const glass = colours[members[0].colour].transparent;
      const mesh = new InstancedMesh(surface, new MeshLambertMaterial({ side: DoubleSide, transparent: glass, opacity: glass ? 0.5 : 1, depthWrite: !glass }), members.length);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(3 * members.length), 3);
      mesh.frustumCulled = false;
      const edge_geometry = new InstancedBufferGeometry();
      edge_geometry.setAttribute("position", edges.getAttribute("position"));
      const edge_rows = ["row_x", "row_y", "row_z"].map((name) => {
        const row = new InstancedBufferAttribute(new Float32Array(4 * members.length), 4);
        edge_geometry.setAttribute(name, row);
        return row;
      });
      const edge_colours = new InstancedBufferAttribute(new Float32Array(3 * members.length), 3);
      edge_geometry.setAttribute("edge_colour", edge_colours);
      const lines = new LineSegments(edge_geometry, edge_material);
      lines.frustumCulled = false;
      this.scene.add(mesh, lines);
      this.batches.set(key, { mesh, edges: lines, edge_colours, edge_rows, ids: new Int32Array(members.length) });
    }
  }

  dispose(): void {
    for (const { mesh, edges } of this.batches.values()) {
      this.scene.remove(mesh, edges);
      mesh.geometry.dispose();
      (mesh.material as MeshLambertMaterial).dispose();
      mesh.dispose();
      edges.geometry.dispose();
    }
    this.batches = new Map();
  }

  /** Move the groups. The next call of `show` uses the new places. */
  set_pose(transforms: Transform[]): void {
    this.pose = transforms;
  }

  /** Show a colour in place of another one until the next build. */
  preview_colour(from: number, to: number): void {
    this.colour_preview.set(from, to);
  }

  /** Show only these pieces. New pieces get a bright outline and older pieces fade. */
  show(ids: Iterable<number>, highlighted: ReadonlySet<number>): void {
    this.order = undefined;
    const counts = new Map<string, number>();
    for (const id of ids) {
      const key = geometry_key(this.model!.pieces[id]);
      const slot = counts.get(key) ?? 0;
      counts.set(key, slot + 1);
      const is_new = highlighted.has(id);
      this.write_slot(this.batches.get(key)!, slot, id, { is_new, is_faded: highlighted.size > 0 && !is_new, lift: 0 });
    }
    for (const [key, batch] of this.batches) {
      this.set_count(batch, counts.get(key) ?? 0);
      this.upload(batch);
    }
  }

  /** Prepare a build that grows piece by piece. */
  load_order(ids: number[]): void {
    this.show(ids, new Set());
    const per_batch = new Map<string, number[]>();
    const slots = new Int32Array(ids.length);
    const keys = ids.map((id, position) => {
      const key = geometry_key(this.model!.pieces[id]);
      const list = per_batch.get(key) ?? [];
      per_batch.set(key, list);
      slots[position] = list.push(position) - 1;
      return key;
    });
    this.order = { ids, keys, slots, per_batch };
    this.lifted = [];
  }

  /** Show the first pieces of the prepared order. `lift_of` gives the height of the last ones, from `first_moving` on. */
  show_first(count: number, first_moving: number, lift_of: (position: number) => number): void {
    const { ids, keys, slots, per_batch } = this.order!;
    const changed = new Map<string, [number, number]>();
    const place = (position: number, lift: number) => {
      const key = keys[position];
      const slot = slots[position];
      this.write_slot(this.batches.get(key)!, slot, ids[position], { is_new: false, is_faded: false, lift });
      const range = changed.get(key);
      if (!range) changed.set(key, [slot, slot]);
      else {
        range[0] = Math.min(range[0], slot);
        range[1] = Math.max(range[1], slot);
      }
    };
    for (const position of this.lifted) place(position, 0);
    this.lifted = [];
    for (let position = first_moving; position < count; position++) {
      place(position, lift_of(position));
      this.lifted.push(position);
    }
    for (const [key, positions] of per_batch) this.set_count(this.batches.get(key)!, count_below(positions, count));
    for (const [key, range] of changed) this.upload(this.batches.get(key)!, range);
  }

  /** The visible piece at a place in the picture. */
  pick(ray: Raycaster): number | undefined {
    const meshes = [...this.batches.values()].map(({ mesh }) => mesh).filter((mesh) => mesh.visible);
    // The pieces can have new places since the last search.
    for (const mesh of meshes) mesh.boundingSphere = null;
    const hit = ray.intersectObjects(meshes, false)[0];
    if (!hit) return undefined;
    return [...this.batches.values()].find(({ mesh }) => mesh === hit.object)!.ids[hit.instanceId!];
  }

  private set_count({ mesh, edges }: PartBatch, count: number): void {
    mesh.count = count;
    mesh.visible = edges.visible = count > 0;
    edges.geometry.instanceCount = count;
  }

  /** Send the slots to the graphics card. Without a range, send all of them. */
  private upload({ mesh, edge_rows, edge_colours }: PartBatch, range?: [number, number]): void {
    for (const attribute of [mesh.instanceMatrix, mesh.instanceColor!, ...edge_rows, edge_colours]) {
      attribute.clearUpdateRanges();
      if (range) attribute.addUpdateRange(range[0] * attribute.itemSize, (range[1] - range[0] + 1) * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }

  private write_slot({ mesh, edge_rows, edge_colours, ids }: PartBatch, slot: number, id: number, { is_new, is_faded, lift }: PieceLook): void {
    const piece = this.model!.pieces[id];
    ids[slot] = id;
    const rows = place_piece(piece, this.pose[piece.group]);
    const kind = parts[piece.part].kind;
    if (lift && (kind === "wheel" || kind === "tyre")) {
      // Push the assembled rim and tire in along the shaft, through the reserved wheel well.
      rows[piece.facing % 2 ? 7 : 3] += piece.facing < 2 ? lift : -lift;
    } else {
      rows[11] += lift + (piece.section === "lid" ? this.lid_lift : 0);
    }
    mesh.setMatrixAt(slot, slot_matrix.set(...(rows as FirstRows), 0, 0, 0, 1));
    const [red, green, blue] = colours[(this.painted.has(id) ? undefined : this.colour_preview.get(piece.colour)) ?? piece.colour].rgb;
    slot_colour.setRGB(red / 255, green / 255, blue / 255, SRGBColorSpace);
    if (is_faded) slot_colour.lerp(faded_mix, 0.4);
    mesh.setColorAt(slot, slot_colour);
    edge_rows.forEach((row, at) => row.setXYZW(slot, rows[4 * at], rows[4 * at + 1], rows[4 * at + 2], rows[4 * at + 3]));
    if (is_new) edge_colours.setXYZ(slot, ...(red > 150 && green < 140 && blue < 140 ? highlight_on_red : highlight_colour));
    else {
      // Tone outlines to the plastic. Heavy black wires obscure thin trim
      // when hundreds of studs share a small view.
      const dark = 0.299 * red + 0.587 * green + 0.114 * blue < 60;
      const edge = (channel: number) => dark ? 0.16 + channel / 510 : channel / 560;
      edge_colours.setXYZ(slot, edge(red), edge(green), edge(blue));
    }
  }
}

const slot_matrix = new Matrix4();
const slot_colour = new Color();

/** Number of entries in a sorted list that are smaller than the limit. */
function count_below(sorted: number[], limit: number): number {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] < limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

type FirstRows = [number, number, number, number, number, number, number, number, number, number, number, number];

/** Placement of a piece: its grid position, then the movement of its group. */
function place_piece({ x, y, z }: Piece, moved?: Transform): Transform {
  const corner: [number, number, number] = [x * stud_pitch_mm, y * stud_pitch_mm, z * plate_height_mm];
  if (!moved) return [1, 0, 0, corner[0], 0, 1, 0, corner[1], 0, 0, 1, corner[2]];
  const [end_x, end_y, end_z] = transform_point(moved, corner);
  return [moved[0], moved[1], moved[2], end_x, moved[4], moved[5], moved[6], end_y, moved[8], moved[9], moved[10], end_z];
}

type Corners = { low: Vector3; high: Vector3 };

/** Outer corners of each piece, with its studs. */
function* piece_corners(model: BrickModel, ids: Iterable<number>, lid_lift = 0): Generator<Corners> {
  const box = { low: new Vector3(), high: new Vector3() };
  for (const id of ids) {
    const { x, y, z, size_x, size_y, size_z } = model.pieces[id];
    if (equipment(model.pieces[id].part)) {
      const { low, high } = hardware_bounds(model.pieces[id]);
      box.low.fromArray(low);
      box.high.fromArray(high);
      yield box;
      continue;
    }
    box.low.set(x * stud_pitch_mm, y * stud_pitch_mm, z * plate_height_mm);
    box.high.set((x + size_x) * stud_pitch_mm, (y + size_y) * stud_pitch_mm, (z + size_z) * plate_height_mm + 1.7);
    if (model.pieces[id].section === "lid") {
      box.low.z += lid_lift;
      box.high.z += lid_lift;
    }
    yield box;
  }
}

function bounds_of(boxes: Iterable<Corners>): Sphere {
  const low = new Vector3(Infinity, Infinity, Infinity);
  const high = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const box of boxes) {
    low.min(box.low);
    high.max(box.high);
  }
  return new Sphere(low.clone().add(high).multiplyScalar(0.5), high.distanceTo(low) / 2);
}

/** Set an orthographic camera so that the boxes fill the picture. `boxes` starts a new pass each time. */
function frame_boxes(camera: OrthographicCamera, boxes: () => Iterable<Corners>, direction: Vector3, aspect: number, padding: number): Vector3 {
  const { center, radius } = bounds_of(boxes());
  camera.up.set(0, 0, 1);
  camera.position.copy(center).addScaledVector(direction.clone().normalize(), radius * 4 + 100);
  camera.lookAt(center);
  camera.updateMatrixWorld();
  // Measure the boxes as the camera sees them, so that no space is wasted.
  let [left, right, bottom, top] = [Infinity, -Infinity, Infinity, -Infinity];
  const corner = new Vector3();
  for (const { low, high } of boxes()) {
    for (let bits = 0; bits < 8; bits++) {
      corner.set(bits & 1 ? high.x : low.x, bits & 2 ? high.y : low.y, bits & 4 ? high.z : low.z).applyMatrix4(camera.matrixWorldInverse);
      left = Math.min(left, corner.x);
      right = Math.max(right, corner.x);
      bottom = Math.min(bottom, corner.y);
      top = Math.max(top, corner.y);
    }
  }
  const shift = new Vector3((left + right) / 2, (bottom + top) / 2, 0).transformDirection(camera.matrixWorld).multiplyScalar(Math.hypot((left + right) / 2, (bottom + top) / 2));
  camera.position.add(shift);
  set_view_height(camera, Math.max((top - bottom) / 2, (right - left) / 2 / aspect, 6) * padding, aspect, radius);
  return center.add(shift);
}

function set_view_height(camera: OrthographicCamera, half_height: number, aspect: number, radius: number): void {
  camera.top = half_height;
  camera.bottom = -half_height;
  camera.left = -half_height * aspect;
  camera.right = half_height * aspect;
  camera.near = 0.1;
  camera.far = radius * 8 + 400;
  camera.zoom = 1;
  camera.updateProjectionMatrix();
}

function frame_pieces(camera: OrthographicCamera, model: BrickModel, ids: number[], direction: Vector3, aspect: number, padding: number): Vector3 {
  return frame_boxes(camera, () => piece_corners(model, ids), direction, aspect, padding);
}

export interface ModelBounds extends Sphere {
  /** Largest width from any side, and the height. */
  width: number;
  height: number;
}

export function model_bounds(model: BrickModel, lift = 0): ModelBounds {
  const sphere = bounds_of(piece_corners(model, model.pieces.keys(), lift));
  return Object.assign(sphere, { width: Math.hypot(model.nx, model.ny) * stud_pitch_mm, height: model.nz * plate_height_mm + lift });
}

/** A camera that goes round the model. The model fits in the picture from every side. */
export function orbit_model(camera: OrthographicCamera, { center, radius, width, height }: ModelBounds, direction: Vector3, aspect: number): void {
  const away = direction.clone().normalize();
  camera.up.set(0, 0, 1);
  camera.position.copy(center).addScaledVector(away, radius * 4 + 100);
  camera.lookAt(center);
  const seen_height = height * Math.hypot(away.x, away.y) + width * away.z;
  set_view_height(camera, (Math.max(seen_height, width / aspect) / 2) * 1.12, aspect, radius);
}

/** First view of a finished model. Flat models look best from above. */
export function overview_direction(model: BrickModel): Vector3 {
  return overview_for_size([model.nx * stud_pitch_mm, model.ny * stud_pitch_mm, model.nz * plate_height_mm]);
}

export function overview_for_size([width, depth, height]: number[]): Vector3 {
  const longest = Math.max(width, depth);
  if (height < 0.15 * longest) return new Vector3(0, -0.28, 1);
  // Long vehicles read more clearly from the side, with the wheels in view.
  if (height < 0.5 * longest && Math.min(width, depth) < 0.62 * longest) {
    return width > depth ? new Vector3(0.65, -1, 0.46) : new Vector3(1, -0.65, 0.46);
  }
  return step_direction(0);
}

export function step_direction(view: number): Vector3 {
  const [x, y] = view_directions[view];
  return new Vector3(x, y, camera_climb);
}

/** Something that the viewer can draw with its own camera. */
export interface Film {
  readonly scene: Scene;
  readonly camera: OrthographicCamera;
  set_aspect(aspect: number): void;
}

/** The interactive 3D view. It shows the source file, the brick model, or a film of the build. */
export class Viewer {
  private readonly renderer: WebGLRenderer;
  private readonly bricks = new BrickScene();
  readonly source = new SourceScene();
  private readonly camera = new OrthographicCamera();
  private readonly controls: OrbitControls;
  private model: BrickModel | undefined;
  private film: Film | undefined;
  private is_source = false;
  private frame_request = 0;
  private shown: { ids: number[]; highlighted: ReadonlySet<number> } = { ids: [], highlighted: new Set() };
  private aimed: { boxes: () => Iterable<Corners>; padding: number; center: Vector3 } | undefined;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.addEventListener("change", () => this.request_frame());
    canvas.addEventListener("webglcontextrestored", () => this.request_frame());
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  load(model: BrickModel): void {
    this.model = model;
    this.shown = { ids: [], highlighted: new Set() };
    this.bricks.load(model);
  }

  show(ids: number[], highlighted: ReadonlySet<number>): void {
    this.use(false);
    this.shown = { ids, highlighted };
    this.bricks.show(ids, highlighted);
    this.request_frame();
  }

  show_source(): void {
    this.use(true);
    this.request_frame();
  }

  /** Draw a film until the next call of `show` or `show_source`. */
  show_film(film: Film): void {
    this.use(false);
    this.film = film;
    this.controls.enabled = false;
    this.resize();
    this.request_frame();
  }

  private use(is_source: boolean): void {
    this.is_source = is_source;
    this.film = undefined;
    this.controls.enabled = true;
  }

  preview_colour(from: number, to: number): void {
    this.bricks.preview_colour(from, to);
    if (this.model && !this.is_source && !this.film) this.show(this.shown.ids, this.shown.highlighted);
  }

  /** Move the joints. No values means the rest position. */
  pose(values: number[]): void {
    this.bricks.set_pose(this.model && values.some((value) => value !== 0) ? group_transforms(this.model.joints, values) : []);
    this.show(this.shown.ids, this.shown.highlighted);
  }

  lift_lid(mm: number): void {
    this.bricks.lid_lift = mm;
  }

  /** Direction from the model to the camera. */
  direction(): Vector3 {
    return this.camera.position.clone().sub(this.controls.target);
  }

  aim(ids: number[], direction: Vector3, padding = 1.12): void {
    const { model } = this;
    if (model && ids.length > 0) this.aim_at(() => piece_corners(model, ids, this.bricks.lid_lift), direction, padding);
  }

  aim_source(direction: Vector3): void {
    this.aim_at(() => this.source.boxes(), direction, 1.2);
  }

  /** The component and the triangle of the source at a place in the page. */
  source_at(page_x: number, page_y: number): SourcePlace | undefined {
    return this.source.pick(this.place_in_view(page_x, page_y), this.camera);
  }

  /** The brick at a place in the page. */
  piece_at(page_x: number, page_y: number): number | undefined {
    const ray = new Raycaster();
    ray.setFromCamera(this.place_in_view(page_x, page_y), this.camera);
    return this.bricks.pick(ray);
  }

  /** Bricks with a colour of their own keep it when a person tries a colour for the whole palette. */
  keep_colours(painted: ReadonlySet<number>): void {
    this.bricks.painted = painted;
  }

  private place_in_view(page_x: number, page_y: number): Vector2 {
    const { left, top, width, height } = this.canvas.getBoundingClientRect();
    return new Vector2(((page_x - left) / width) * 2 - 1, 1 - ((page_y - top) / height) * 2);
  }

  private aim_at(boxes: () => Iterable<Corners>, direction: Vector3, padding: number): void {
    const { clientWidth, clientHeight } = this.canvas;
    const center = frame_boxes(this.camera, boxes, direction, Math.max(1, clientWidth) / Math.max(1, clientHeight), padding);
    this.aimed = { boxes, padding, center };
    this.controls.target.copy(center);
    this.controls.update();
    this.request_frame();
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.canvas;
    if (clientWidth === 0 || clientHeight === 0) return;
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.setSize(clientWidth, clientHeight, false);
    if (this.film) {
      this.film.set_aspect(clientWidth / clientHeight);
      this.request_frame();
    } else if (this.aimed) {
      // Keep a close-up in place while a tool opens, the phone turns, or the keyboard appears.
      const zoom = this.camera.zoom;
      const offset = this.controls.target.clone().sub(this.aimed.center);
      this.aim_at(this.aimed.boxes, this.direction(), this.aimed.padding);
      this.controls.target.add(offset);
      this.camera.position.add(offset);
      this.camera.zoom = zoom;
      this.camera.updateProjectionMatrix();
      this.controls.update();
    }
  }

  request_frame(): void {
    cancelAnimationFrame(this.frame_request);
    this.frame_request = requestAnimationFrame(() => {
      const { film } = this;
      this.renderer.render(film ? film.scene : this.is_source ? this.source.scene : this.bricks.scene, film ? film.camera : this.camera);
    });
  }
}

/** Renders still pictures for the instruction book and the part icons. */
export class PictureMaker {
  private readonly canvas = document.createElement("canvas");
  private readonly renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  private readonly book = new BrickScene();
  private readonly icon = new BrickScene();
  private readonly camera = new OrthographicCamera();
  private readonly icons = new Map<string, string>();
  private model: BrickModel | undefined;

  load(model: BrickModel): void {
    this.model = model;
    this.book.load(model);
  }

  cover_picture(width: number, height: number, background: string): string {
    return this.book_picture(this.model!.pieces.map((_, id) => id), new Set(), overview_direction(this.model!), width, height, background);
  }

  step_picture(ids: number[], highlighted: ReadonlySet<number>, view: number, width: number, height: number, background: string): string {
    return this.book_picture(ids, highlighted, step_direction(view), width, height, background);
  }

  private book_picture(ids: number[], highlighted: ReadonlySet<number>, direction: Vector3, width: number, height: number, background: string): string {
    this.book.show(ids, highlighted);
    frame_pieces(this.camera, this.model!, ids, direction, width / height, 1.06);
    this.draw(this.book, width, height, background);
    return this.canvas.toDataURL("image/jpeg", 0.88);
  }

  /** Picture of one part. PNG with a clear background. */
  part_icon(part: number, colour: number): string {
    const key = `${part}/${colour}`;
    const known = this.icons.get(key);
    if (known) return known;
    const { length, width, height } = parts[part];
    const piece: Piece = { part, colour, x: 0, y: 0, z: 0, size_x: length, size_y: width, size_z: height, facing: 3, mounted_on: -1, group: 0 };
    const model: BrickModel = { nx: length, ny: width, nz: height, pieces: [piece], joints: [] };
    this.icon.load(model);
    this.icon.show([0], new Set());
    frame_pieces(this.camera, model, [0], new Vector3(-0.75, -1.25, 1.1), 1, 1.06);
    this.draw(this.icon, 144, 144, undefined);
    const url = this.canvas.toDataURL("image/png");
    this.icons.set(key, url);
    return url;
  }

  private draw(bricks: BrickScene, width: number, height: number, background: string | undefined): void {
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.renderer.setClearColor(background ?? "#ffffff", background ? 1 : 0);
    this.renderer.render(bricks.scene, this.camera);
  }
}
