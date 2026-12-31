import { BufferGeometry, Float32BufferAttribute } from "three";
import { parts } from "../core/catalog";
import { has_stud } from "../core/layout";
import { plate_height_mm, stud_pitch_mm } from "../core/types";
import type { Piece } from "../core/types";

type Point = [number, number, number];

const gap = 0.08;
const stud_radius = 2.4;
const stud_height = 1.7;
/** Centre of a pin hole above the bottom of its brick. */
const hole_height = 5.6;

export interface PartGeometry {
  surface: BufferGeometry;
  edges: BufferGeometry;
}

/** Pieces with the same key have the same shape and direction. */
export function geometry_key(piece: Piece): string {
  return `${piece.part}/${piece.size_x}/${piece.size_y}/${piece.facing}/${piece.mounted_on >= 0 ? 1 : 0}`;
}

class GeometryBuilder {
  readonly triangles: number[] = [];
  readonly lines: number[] = [];

  polygon(points: Point[]): void {
    for (let index = 1; index + 1 < points.length; index++) this.triangles.push(...points[0], ...points[index], ...points[index + 1]);
  }

  outline(points: Point[]): void {
    points.forEach((point, index) => this.lines.push(...point, ...points[(index + 1) % points.length]));
  }

  /** Solid between a profile and its copy. The profile is a convex polygon with its normal opposite to the sweep. */
  extrude(profile: Point[], sweep: Point): void {
    const moved = profile.map((point) => point.map((value, axis) => value + sweep[axis]) as Point);
    this.polygon(profile);
    this.polygon([...moved].reverse());
    this.outline(profile);
    this.outline(moved);
    profile.forEach((point, index) => {
      const next = (index + 1) % profile.length;
      this.polygon([point, moved[index], moved[next], profile[next]]);
      this.lines.push(...point, ...moved[index]);
    });
  }

  box(low: Point, high: Point): void {
    this.extrude([[low[0], low[1], low[2]], [low[0], high[1], low[2]], [high[0], high[1], low[2]], [high[0], low[1], low[2]]], [0, 0, high[2] - low[2]]);
  }

  /** A stud from `base` along `axis`. */
  stud(base: Point, axis: Point, segments: number, has_outline: boolean): void {
    const [side, other]: [Point, Point] = axis[2] !== 0 ? [[1, 0, 0], [0, 1, 0]] : axis[0] !== 0 ? [[0, axis[0], 0], [0, 0, 1]] : [[0, 0, axis[1]], [1, 0, 0]];
    const ring = (height: number): Point[] =>
      Array.from({ length: segments }, (_, index) => {
        const angle = (2 * Math.PI * index) / segments;
        return [0, 1, 2].map((dimension) => base[dimension] + axis[dimension] * height + stud_radius * (Math.cos(angle) * side[dimension] + Math.sin(angle) * other[dimension])) as Point;
      });
    const [bottom, top] = [ring(0), ring(stud_height)];
    this.polygon(top);
    if (has_outline) this.outline(top);
    bottom.forEach((point, index) => {
      const next = (index + 1) % segments;
      this.polygon([point, bottom[next], top[next], top[index]]);
    });
  }

  /** A closed cylinder from `base` along `axis`. */
  cylinder(base: Point, axis: Point, radius: number, length: number, segments: number): void {
    this.extrude(this.circle(base, axis, radius, segments).reverse(), axis.map((value) => value * length) as Point);
  }

  circle(base: Point, axis: Point, radius: number, segments: number): Point[] {
    const [side, other]: [Point, Point] = axis[2] !== 0 ? [[1, 0, 0], [0, 1, 0]] : axis[0] !== 0 ? [[0, 1, 0], [0, 0, 1]] : [[0, 0, 1], [1, 0, 0]];
    return Array.from({ length: segments }, (_, index) => {
      const angle = (2 * Math.PI * index) / segments;
      return [0, 1, 2].map((dimension) => base[dimension] + radius * (Math.cos(angle) * side[dimension] + Math.sin(angle) * other[dimension])) as Point;
    });
  }

  build(): PartGeometry {
    const surface = new BufferGeometry();
    surface.setAttribute("position", new Float32BufferAttribute(this.triangles, 3));
    surface.computeVertexNormals();
    const edges = new BufferGeometry();
    edges.setAttribute("position", new Float32BufferAttribute(this.lines, 3));
    return { surface, edges };
  }
}

/** Shape of a piece in millimetres. The origin is the minimum corner of its cells. */
export function make_part_geometry(piece: Piece, stud_segments: number, has_stud_outlines = true): PartGeometry {
  const builder = new GeometryBuilder();
  const { kind } = parts[piece.part];
  const width = piece.size_x * stud_pitch_mm;
  const depth = piece.size_y * stud_pitch_mm;
  const height = piece.size_z * plate_height_mm;
  const low: Point = [gap, gap, 0];
  const high: Point = [width - gap, depth - gap, height - 0.04];
  const [facing_x, facing_y] = [[1, 0], [0, 1], [-1, 0], [0, -1]][piece.facing];

  const middle: Point = [width / 2, depth / 2, 0];
  if (kind === "pin") {
    const axis: Point = facing_x !== 0 ? [1, 0, 0] : [0, 1, 0];
    const start: Point = facing_x !== 0 ? [0.1, depth / 2, hole_height] : [width / 2, 0.1, hole_height];
    builder.cylinder(start, axis, 2.4, 2 * stud_pitch_mm - 0.2, stud_segments);
    return builder.build();
  }
  if (kind === "axle") {
    builder.cylinder([middle[0], middle[1], 0], [0, 0, 1], 2.2, height, 4);
    return builder.build();
  }
  if (kind === "bush") {
    builder.cylinder([middle[0], middle[1], piece.facing === 0 ? height - 8 : 0], [0, 0, 1], 3.6, 7.9, stud_segments);
    return builder.build();
  }
  if (kind === "turntable_top") {
    builder.cylinder([middle[0], middle[1], 1.6], [0, 0, 1], 7, height - 1.64, 2 * stud_segments);
    add_studs();
    return builder.build();
  }
  if (piece.mounted_on >= 0) {
    // One plate thick, on the side of the cell that touches the wall.
    if (facing_x > 0) high[0] = plate_height_mm;
    if (facing_x < 0) low[0] = width - plate_height_mm;
    if (facing_y > 0) high[1] = plate_height_mm;
    if (facing_y < 0) low[1] = depth - plate_height_mm;
    builder.box(low, high);
    return builder.build();
  }

  if (kind === "slope" || kind === "inverted_slope" || kind === "cheese_slope") {
    // Profile across the slope: distance from the back, then height.
    const run = (facing_x !== 0 ? width : depth) - 2 * gap;
    const profile: [number, number][] =
      kind === "slope" ? [[0, 0], [run, 0], [run, 1.6], [stud_pitch_mm - gap, high[2]], [0, high[2]]]
      : kind === "inverted_slope" ? [[0, 0], [stud_pitch_mm - gap, 0], [run, height - 1.6], [run, high[2]], [0, high[2]]]
      : [[0, 0], [run, 0], [run, 1.6], [1.6, height - 0.96], [0, height - 0.96]];
    const place = ([distance, z]: [number, number]): Point =>
      facing_x > 0 ? [gap + distance, gap, z] : facing_x < 0 ? [width - gap - distance, depth - gap, z]
      : facing_y > 0 ? [width - gap, gap + distance, z] : [gap, depth - gap - distance, z];
    const span = (facing_x !== 0 ? depth : width) - 2 * gap;
    builder.extrude(profile.map(place), facing_x !== 0 ? [0, facing_x * span, 0] : [-facing_y * span, 0, 0]);
  } else if (kind === "round_brick") {
    builder.cylinder([middle[0], middle[1], 0], [0, 0, 1], width / 2 - gap, high[2], 2 * stud_segments);
  } else if (kind === "turntable_base") {
    builder.box(low, [high[0], high[1], 1.56]);
  } else {
    builder.box(low, high);
  }
  if (kind === "pin_brick") {
    // Draw the rim of the hole on both faces.
    const axis: Point = piece.size_x < piece.size_y ? [1, 0, 0] : [0, 1, 0];
    for (const end of [0, 1]) {
      const centre: Point = axis[0] ? [end ? width : 0, middle[1], hole_height] : [middle[0], end ? depth : 0, hole_height];
      builder.outline(builder.circle(centre, axis, 3.2, stud_segments));
      builder.outline(builder.circle(centre, axis, 2.4, stud_segments));
    }
  }

  add_studs();
  return builder.build();

  function add_studs(): void {
    for (let y = 0; y < piece.size_y; y++) {
      for (let x = 0; x < piece.size_x; x++) {
        if (has_stud(piece, piece.x + x, piece.y + y)) builder.stud([(x + 0.5) * stud_pitch_mm, (y + 0.5) * stud_pitch_mm, high[2]], [0, 0, 1], stud_segments, has_stud_outlines);
        if (kind !== "side_stud_brick") continue;
        // The side studs sit 4 mm and 12 mm above the bottom of the 16 mm brick.
        for (const level of [4, 12]) {
          const centre: Point = [(x + 0.5) * stud_pitch_mm, (y + 0.5) * stud_pitch_mm, level];
          centre[0] += facing_x * (stud_pitch_mm / 2 - gap);
          centre[1] += facing_y * (stud_pitch_mm / 2 - gap);
          builder.stud(centre, [facing_x, facing_y, 0], stud_segments, has_stud_outlines);
        }
      }
    }
  }
}
