import { Box3, BufferAttribute, BufferGeometry, Color, DataTexture, DoubleSide, Group, Mesh, MeshLambertMaterial, Raycaster, RepeatWrapping, Scene, SRGBColorSpace, Vector3 } from "three";
import type { OrthographicCamera, Vector2 } from "three";
import type { SceneGeometry } from "../core/types";
import { add_lights } from "./lights";

/** The source gets this size on screen units, whatever unit the file uses. */
const display_size = 200;
const selected_colour = new Color("#ff7a00");

/** The source file as it is, with one object per component. */
export class SourceScene {
  readonly scene = new Scene();
  private readonly holder = new Group();
  private components: Mesh<BufferGeometry, MeshLambertMaterial[]>[] = [];
  private materials: MeshLambertMaterial[] = [];
  private selected_materials: MeshLambertMaterial[] = [];

  constructor() {
    add_lights(this.scene);
    this.scene.add(this.holder);
  }

  load(source: SceneGeometry): void {
    for (const { geometry } of this.components) geometry.dispose();
    for (const material of [...this.materials, ...this.selected_materials]) {
      material.map?.dispose();
      material.dispose();
    }
    this.holder.clear();
    const maps = [undefined, ...source.textures.map(({ width, height, data }) => {
      const texture = new DataTexture(new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as Uint8Array<ArrayBuffer>, width, height);
      texture.colorSpace = SRGBColorSpace;
      texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.needsUpdate = true;
      return texture;
    })];
    const make = (is_selected: boolean) => maps.map((map) => new MeshLambertMaterial({
      side: DoubleSide, flatShading: true, vertexColors: true, ...(map ? { map } : {}), ...(is_selected ? { emissive: selected_colour, emissiveIntensity: 0.75 } : {}),
    }));
    this.materials = make(false);
    this.selected_materials = make(true);
    this.components = split_by_body(source).map((triangles) => new Mesh(make_geometry(source, triangles), this.materials));
    this.components.forEach((mesh, body) => {
      mesh.userData.body = body;
      if (mesh.geometry.getAttribute("position").count > 0) this.holder.add(mesh);
    });
    const size = new Box3().setFromObject(this.holder).getSize(new Vector3());
    this.holder.scale.setScalar(display_size / Math.max(size.x, size.y, size.z, 1e-9));
    this.holder.updateMatrixWorld(true);
  }

  /** Hide the removed components and mark the selected ones. */
  mark(selected: ReadonlySet<number>, removed: ReadonlySet<number>): void {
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

  pick(place: Vector2, camera: OrthographicCamera): number | undefined {
    const ray = new Raycaster();
    ray.setFromCamera(place, camera);
    return ray.intersectObjects(this.components.filter((mesh) => mesh.visible && mesh.parent), false)[0]?.object.userData.body as number | undefined;
  }
}

function split_by_body({ body_ids, body_names, positions }: SceneGeometry): number[][] {
  const lists: number[][] = Array.from({ length: body_names?.length ?? 1 }, () => []);
  for (let triangle = 0; triangle * 9 < positions.length; triangle++) lists[body_ids?.[triangle] ?? 0].push(triangle);
  return lists;
}

function make_geometry({ positions, colours, uvs, texture_indices }: SceneGeometry, triangles: number[]): BufferGeometry {
  // Triangles with the same texture stand together, so that each texture needs one drawing group.
  const sorted = uvs.length > 0 ? [...triangles].sort((first, second) => texture_indices[first] - texture_indices[second]) : triangles;
  const copy = <Type extends Float32Array | Uint8Array>(source: Type, target: Type, stride: number): Type => {
    sorted.forEach((triangle, at) => target.set(source.subarray(triangle * stride, (triangle + 1) * stride), at * stride));
    return target;
  };
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(copy(positions, new Float32Array(9 * sorted.length), 9), 3));
  // The file has sRGB colours. The renderer mixes light in linear values.
  const linear = new Float32Array(9 * sorted.length);
  sorted.forEach((triangle, at) => {
    for (let index = 0; index < 9; index++) linear[9 * at + index] = to_linear[colours[9 * triangle + index]];
  });
  geometry.setAttribute("color", new BufferAttribute(linear, 3));
  if (uvs.length > 0) geometry.setAttribute("uv", new BufferAttribute(copy(uvs, new Float32Array(6 * sorted.length), 6), 2));
  let start = 0;
  for (let at = 1; at <= sorted.length; at++) {
    if (at < sorted.length && texture_indices[sorted[at]] === texture_indices[sorted[start]]) continue;
    geometry.addGroup(3 * start, 3 * (at - start), texture_indices[sorted[start]] + 1);
    start = at;
  }
  return geometry;
}

const to_linear = Float32Array.from({ length: 256 }, (_, value) => new Color().setRGB(value / 255, 0, 0, SRGBColorSpace).r);
