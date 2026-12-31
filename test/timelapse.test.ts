import { InstancedMesh, Matrix4, Vector3 } from "three";
import { expect, test } from "vitest";
import { find_part } from "../src/core/catalog";
import { bearing, wheel_sets } from "../src/core/wheel_parts";
import type { BrickModel, Piece } from "../src/core/types";
import { Timelapse } from "../src/ui/timelapse";

function positions(film: Timelapse, t: number) {
  film.set_time(t);
  const m = new Matrix4();
  return film.scene.children.flatMap(mesh => {
    if (!(mesh instanceof InstancedMesh)) return [];
    return Array.from({ length: mesh.count }, (_, i) => {
      mesh.getMatrixAt(i, m);
      return new Vector3().setFromMatrixPosition(m);
    });
  });
}

test.each([0,1,2,3] as const)("a wheel in direction %i slides in as one assembly, even when scrubbing backwards", facing => {
  const { tyre, wheel, axle } = wheel_sets[1];
  const pieces: Piece[] = [bearing, axle, wheel, tyre].map((part, i) => ({
    part, colour:0, x:5, y:5, z:5, size_x:facing%2 ? 2 : 1, size_y:facing%2 ? 1 : 2,
    size_z:3, facing, group:0, mounted_on:i-1, wheel_set:tyre,
  }));
  const model: BrickModel = { nx:12, ny:12, nz:16, pieces, joints:[] };
  const film = new Timelapse(model, [0,1,2,3], { seconds:2, turns_camera:false });
  const [block, shaft] = positions(film, 0.15);
  expect(block).toEqual(shaft);
  expect(block.z).toBeGreaterThan(16);
  const moving = positions(film, 0.95);
  const final = positions(film, 2);
  expect(moving[2]).toEqual(moving[3]);
  const delta = moving[2].clone().sub(final[2]);
  expect(delta.z).toEqual(0);
  expect(delta.getComponent(facing % 2) * (facing < 2 ? 1 : -1)).toBeGreaterThan(0);
  expect(delta.getComponent(1 - facing % 2)).toBe(0);
  expect(positions(film, 0.95)).toEqual(moving);
  expect(positions(film, 0)).toEqual([]);
  film.dispose();
});

test("film demonstrates vertical lid removal, reseating, and rewind without moving the tub", () => {
  const plate: Piece = { part:find_part("plate",2,2), x:0,y:0,z:0,size_x:2,size_y:2,size_z:1,
    group:0,colour:0,mounted_on:-1,facing:0 };
  const pieces: Piece[] = [plate, { ...plate, section:"lid", z:1 }];
  const film = new Timelapse({ nx:2,ny:2,nz:2,pieces,joints:[] }, [0,1], { seconds:2, turns_camera:true });
  const closed = positions(film,2);
  const raised = positions(film,4.6);
  expect(raised[0]).toEqual(closed[0]);
  expect(raised[1].z - closed[1].z).toBeCloseTo(35);
  expect(raised[1].x).toEqual(closed[1].x);
  expect(raised[1].y).toEqual(closed[1].y);
  expect(positions(film,film.duration)).toEqual(closed);
  expect(positions(film,4.6)).toEqual(raised);
  expect(positions(film,2)).toEqual(closed);
  film.dispose();
});
