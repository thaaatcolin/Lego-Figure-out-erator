import { Box3, BufferAttribute, BufferGeometry, Color, DataTexture, DoubleSide, Group, Mesh, MeshLambertMaterial, Raycaster, RepeatWrapping, Scene, SRGBColorSpace, Vector3 } from "three";
import type { OrthographicCamera, Vector2 } from "three";
import { colours as catalog_colours } from "../core/catalog";
import type { SceneGeometry } from "../core/types";
import { add_lights } from "./lights";

/** The source gets this size on screen units, whatever unit the file uses. */
const display_size = 200;
const selected_colour = new Color("#ff7a00");

export interface SourcePlace {
  component: number;
  triangle: number;
}

/** The source file as it is, with one object per component. */
export class SourceScene {
  readonly scene = new Scene();
  private readonly holder = new Group();
  private source: SceneGeometry | undefined;
  /** The paint that the picture shows now. */
  private drawn_paint: Int16Array | undefined;
  private selected_faces: Mesh<BufferGeometry, MeshLambertMaterial> | undefined;
  private components: Mesh<BufferGeometry, MeshLambertMaterial[]>[] = [];
  private materials: MeshLambertMaterial[] = [];
  private selected_materials: MeshLambertMaterial[] = [];

  constructor() {
    add_lights(this.scene);
    this.scene.add(this.holder);
  }

  load(source: SceneGeometry): void {
    this.source = source;
    this.drawn_paint = source.paint?.slice();
    this.mark_faces(new Set());
    for (const { geometry } of this.components) geometry.dispose();
    for (const material of [...this.materials, ...this.selected_materials]) {
      material.map?.dispose();
      material.dispose();
    }
    this.holder.clear();
    this.holder.scale.setScalar(1);
    const maps = [undefined, ...source.textures.map(({ width, height, data }) => {
      const texture = new DataTexture(new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as Uint8Array<ArrayBuffer>, width, height);
      texture.colorSpace = SRGBColorSpace;
      texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.needsUpdate = true;
      return texture;
    })];
    const make = (is_selected: boolean) => [...maps, undefined].map((map, index) => new MeshLambertMaterial({
      side: DoubleSide, flatShading: true, vertexColors: true, ...(map ? { map } : {}),
      ...(is_selected ? { emissive: selected_colour, emissiveIntensity: 0.75 } : {}),
      ...(index === maps.length ? { transparent: true, opacity: 0.55, depthWrite: false } : {}),
    }));
    this.materials = make(false);
    this.selected_materials = make(true);
    this.components = split_by_part(source).map((triangles) => make_component(source, triangles, this.materials));
    this.components.forEach((mesh, body) => {
      mesh.userData.body = body;
      if (mesh.geometry.getAttribute("position").count > 0) this.holder.add(mesh);
    });
    const size = new Box3().setFromObject(this.holder).getSize(new Vector3());
    this.holder.scale.setScalar(display_size / Math.max(size.x, size.y, size.z, 1e-9));
    this.holder.updateMatrixWorld(true);
  }

  /** Draw the components again whose paint changed. */
  repaint(): void {
    const { source, drawn_paint } = this;
    if (!source?.paint || !drawn_paint) return;
    const changed = new Set<number>();
    source.paint.forEach((colour, triangle) => {
      if (colour !== drawn_paint[triangle]) changed.add(source.part_ids?.[triangle] ?? 0);
    });
    drawn_paint.set(source.paint);
    for (const body of changed) {
      const mesh = this.components[body];
      mesh.geometry.dispose();
      const next = make_component(source, mesh.userData.triangles as number[], this.materials);
      mesh.geometry = next.geometry;
      mesh.userData.triangles = next.userData.triangles;
    }
  }

  private mark_faces(triangles: ReadonlySet<number>): void {
    if (this.selected_faces) {
      this.holder.remove(this.selected_faces);
      this.selected_faces.geometry.dispose();
      this.selected_faces.material.dispose();
      this.selected_faces = undefined;
    }
    if (!this.source || triangles.size === 0) return;
    const { positions } = this.source;
    const corners = new Float32Array(9 * triangles.size);
    let at = 0;
    for (const triangle of triangles) corners.set(positions.subarray(9 * triangle, 9 * (triangle + 1)), 9 * at++);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(corners, 3));
    // The offset puts the mark in front of the face that it covers.
    const material = new MeshLambertMaterial({ side: DoubleSide, flatShading: true, color: selected_colour, emissive: selected_colour, emissiveIntensity: 0.5, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    this.selected_faces = new Mesh(geometry, material);
    this.holder.add(this.selected_faces);
    this.selected_faces.updateMatrixWorld(true);
  }

  /** Hide the removed components. Mark the selected components and the triangles of the selected faces. */
  mark(selected: ReadonlySet<number>, removed: ReadonlySet<number>, faces: ReadonlySet<number>): void {
    this.mark_faces(faces);
    this.components.forEach((mesh, body) => {
      mesh.visible = !removed.has(body);
      mesh.material = selected.has(body) ? this.selected_materials : this.materials;
    });
  }

  /** Box of each visible component. */
  boxes(): { low: Vector3; high: Vector3 }[] {
    const shown = this.components.filter((mesh) => mesh.visible && mesh.parent);
    return (shown.length > 0 ? shown : this.components.filter((mesh) => mesh.parent)).map((mesh) => {
      const { min, max } = new Box3().setFromObject(mesh);
      return { low: min, high: max };
    });
  }

  pick(place: Vector2, camera: OrthographicCamera): SourcePlace | undefined {
    const ray = new Raycaster();
    ray.setFromCamera(place, camera);
    const hit = ray.intersectObjects(this.components.filter((mesh) => mesh.visible && mesh.parent), false)[0];
    if (!hit) return undefined;
    const { body, triangles } = hit.object.userData as { body: number; triangles: number[] };
    return { component: body, triangle: triangles[hit.faceIndex!] };
  }
}

function split_by_part({ part_ids, part_names, positions }: SceneGeometry): number[][] {
  const lists: number[][] = Array.from({ length: part_names?.length ?? 1 }, () => []);
  for (let triangle = 0; triangle * 9 < positions.length; triangle++) lists[part_ids?.[triangle] ?? 0].push(triangle);
  return lists;
}

function make_component(source: SceneGeometry, triangles: number[], materials: MeshLambertMaterial[]): Mesh<BufferGeometry, MeshLambertMaterial[]> {
  const { positions, colours, uvs, texture_indices, paint } = source;
  const is_painted = (triangle: number) => paint !== undefined && paint[triangle] >= 0;
  // Paint covers a texture. The final, untextured material is reserved for transparent paint.
  const texture_of = (triangle: number) => is_painted(triangle)
    ? (catalog_colours[paint![triangle]].transparent ? source.textures.length : -1)
    : texture_indices[triangle] ?? -1;
  // Triangles with the same texture stand together, so that each texture needs one drawing group.
  const needs_sort = uvs.length > 0 || (paint && triangles.some(t => texture_of(t) >= 0));
  const sorted = needs_sort ? [...triangles].sort((first, second) => texture_of(first) - texture_of(second)) : triangles;
  const copy = <Type extends Float32Array | Uint8Array>(source: Type, target: Type, stride: number): Type => {
    sorted.forEach((triangle, at) => target.set(source.subarray(triangle * stride, (triangle + 1) * stride), at * stride));
    return target;
  };
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(copy(positions, new Float32Array(9 * sorted.length), 9), 3));
  // The file has sRGB colours. The renderer mixes light in linear values.
  const linear = new Float32Array(9 * sorted.length);
  sorted.forEach((triangle, at) => {
    const chosen = is_painted(triangle) ? catalog_colours[paint![triangle]].rgb : undefined;
    for (let index = 0; index < 9; index++) linear[9 * at + index] = to_linear[chosen ? chosen[index % 3] : colours[9 * triangle + index]];
  });
  geometry.setAttribute("color", new BufferAttribute(linear, 3));
  if (uvs.length > 0) geometry.setAttribute("uv", new BufferAttribute(copy(uvs, new Float32Array(6 * sorted.length), 6), 2));
  let start = 0;
  for (let at = 1; at <= sorted.length; at++) {
    if (at < sorted.length && texture_of(sorted[at]) === texture_of(sorted[start])) continue;
    geometry.addGroup(3 * start, 3 * (at - start), texture_of(sorted[start]) + 1);
    start = at;
  }
  const mesh = new Mesh(geometry, materials);
  mesh.userData.triangles = sorted;
  return mesh;
}

const to_linear = Float32Array.from({ length: 256 }, (_, value) => new Color().setRGB(value / 255, 0, 0, SRGBColorSpace).r);
