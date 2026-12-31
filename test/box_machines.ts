import type { JointDefinition, SceneGeometry } from "../src/core/types";

/** One box per body: [x, y, z, size_x, size_y, size_z] in source units. */
export function boxes_scene(boxes: number[][]): SceneGeometry {
  const positions: number[] = [];
  const body_ids: number[] = [];
  boxes.forEach(([x, y, z, width, depth, height], body) => {
    const corner = (index: number) => [x + (index & 1 ? width : 0), y + (index & 2 ? depth : 0), z + (index & 4 ? height : 0)];
    for (const [a, b, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]])
      for (const triangle of [[a, b, c], [a, c, d]]) {
        positions.push(...triangle.flatMap(corner));
        body_ids.push(body);
      }
  });
  const colour_values = body_ids.flatMap((body) => Array.from({ length: 3 }, () => (body === 0 ? [180, 0, 0] : [0, 85, 191])).flat());
  return {
    positions: new Float32Array(positions), colours: new Uint8Array(colour_values), uvs: new Float32Array(), texture_indices: new Int16Array(), textures: [],
    has_colour: true, body_ids: Uint16Array.from(body_ids), body_names: boxes.map((_, index) => `Body ${index}`),
  };
}

/** A simple arm: a base, a column that turns and an arm on a shoulder hinge. */
export const arm_scene = boxes_scene([[0, 0, 0, 120, 120, 30], [20, 10, 30, 40, 100, 90], [60, 40, 80, 30, 30, 90]]);
export const arm_joints: JointDefinition[] = [
  { name: "Base", kind: "turntable", axis: "z", parent: -1, bodies: [1] },
  { name: "Shoulder", kind: "hinge", axis: "x", parent: 0, bodies: [2], centre: { y: 55, z: 95 } },
];
