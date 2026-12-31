import type { RasterImage, SceneGeometry } from "./types";

type Point = [number, number, number];

/** Collects triangles for the built-in example shapes. Millimetres, Z up, front faces -y. */
class ShapeBuilder {
  private readonly positions: number[] = [];
  private readonly colours: number[] = [];

  triangle(a: Point, b: Point, c: Point, colour: Point): void {
    this.positions.push(...a, ...b, ...c);
    this.colours.push(...colour, ...colour, ...colour);
  }

  /** An ellipsoid. `paint` can give a colour per surface point. */
  ellipsoid(centre: Point, radius: Point, paint: Point | ((direction: Point) => Point), segments = 36): void {
    const at = (row: number, column: number): Point => {
      const polar = (Math.PI * row) / segments;
      const turn = (2 * Math.PI * column) / (2 * segments);
      return [Math.sin(polar) * Math.cos(turn), Math.sin(polar) * Math.sin(turn), Math.cos(polar)];
    };
    const place = (direction: Point): Point => [0, 1, 2].map((axis) => centre[axis] + radius[axis] * direction[axis]) as Point;
    for (let row = 0; row < segments; row++) {
      for (let column = 0; column < 2 * segments; column++) {
        const [a, b, c, d] = [at(row, column), at(row + 1, column), at(row + 1, column + 1), at(row, column + 1)];
        const colour = typeof paint === "function" ? paint(at(row + 0.5, column + 0.5)) : paint;
        this.triangle(place(a), place(b), place(c), colour);
        this.triangle(place(a), place(c), place(d), colour);
      }
    }
  }

  /** A convex prism between two rings of points with the same count. Rings run counterclockwise from above. */
  prism(bottom: Point[], top: Point[], colour: Point): void {
    const count = bottom.length;
    for (let index = 0; index < count; index++) {
      const next = (index + 1) % count;
      this.triangle(bottom[index], bottom[next], top[next], colour);
      this.triangle(bottom[index], top[next], top[index], colour);
    }
    for (let index = 1; index + 1 < count; index++) {
      this.triangle(bottom[0], bottom[index + 1], bottom[index], colour);
      this.triangle(top[0], top[index], top[index + 1], colour);
    }
  }

  box(low: Point, high: Point, colour: Point): void {
    const ring = (z: number): Point[] => [[low[0], low[1], z], [high[0], low[1], z], [high[0], high[1], z], [low[0], high[1], z]];
    this.prism(ring(low[2]), ring(high[2]), colour);
  }

  build(): SceneGeometry {
    const count = this.positions.length / 9;
    return {
      positions: Float32Array.from(this.positions), colours: Uint8Array.from(this.colours), uvs: new Float32Array(0),
      texture_indices: new Int16Array(count).fill(-1), textures: [], has_colour: true,
    };
  }
}

export function sample_duck(): SceneGeometry {
  const shape = new ShapeBuilder();
  const yellow: Point = [242, 205, 55];
  const orange: Point = [254, 138, 24];
  const black: Point = [5, 19, 29];
  shape.ellipsoid([0, 0, 34], [36, 50, 34], yellow);
  shape.ellipsoid([0, 44, 52], [16, 18, 14], yellow);
  shape.ellipsoid([0, -26, 82], [27, 27, 27], (direction) => (Math.abs(Math.abs(direction[0]) - 0.62) < 0.16 && Math.abs(direction[2] - 0.3) < 0.17 && direction[1] < 0 ? black : yellow));
  shape.ellipsoid([0, -56, 76], [15, 14, 6], orange);
  return shape.build();
}

export function sample_house(): SceneGeometry {
  const shape = new ShapeBuilder();
  const white: Point = [255, 255, 255];
  const red: Point = [201, 26, 9];
  const blue: Point = [54, 174, 191];
  const brown: Point = [88, 42, 18];
  shape.box([-72, -48, 0], [72, 48, 77], white);
  shape.box([-12, -50, 0], [12, -44, 48], brown);
  for (const x of [-56, 24]) shape.box([x, -50, 28.8], [x + 32, -44, 57.6], blue);
  const roof = (y: number, z: number): Point[] => [[-80, -y, z], [80, -y, z], [80, y, z], [-80, y, z]];
  shape.prism(roof(56, 77), roof(4, 140), red);
  shape.box([32, 8, 90], [48, 24, 154], [108, 110, 104]);
  return shape.build();
}

/** A small heart picture with a transparent background. */
export function sample_heart(): RasterImage {
  const size = 240;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const x = (column / size - 0.5) * 2.6;
      const y = (0.49 - row / size) * 2.6;
      const value = (x * x + y * y - 1) ** 3 - x * x * y * y * y;
      if (value > 0) continue;
      const shine = Math.hypot(x + 0.5, y - 0.5) < 0.2;
      const edge = value > -0.05;
      data.set(shine ? [255, 255, 255, 255] : edge ? [114, 14, 15, 255] : [201, 26, 9, 255], 4 * (column + size * row));
    }
  }
  return { width: size, height: size, data };
}
