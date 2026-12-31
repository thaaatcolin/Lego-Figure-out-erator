import { find_part, is_available, is_common, parts, parts_of_kind } from "./catalog";
import type { Random } from "./random";
import { empty_cell, hidden_cell } from "./types";
import { for_each_neighbour } from "./voxelize";
import type { Facing, PartKind, Piece, PieceStyle, VoxelGrid } from "./types";
import { cut_corner, place_bows, place_glazing } from "./special";

export const facing_steps: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

const free = -1;
const band_plates = 3;

/** Direction of the view, and the free distance in cells that it needs. */
const view_directions = [[1, 0, 0, 4], [-1, 0, 0, 4], [0, 1, 0, 4], [0, -1, 0, 4], [0, 0, 1, 10]];

export interface LayoutOptions {
  style: PieceStyle;
  use_slopes: boolean;
  use_special?: boolean;
  use_tiles: boolean;
  use_side_studs: boolean;
  /** Allow only parts that many sets contain. */
  common_only: boolean;
  /** Colour for pieces that nobody sees. */
  filler_colour: number;
  /** Plate number where the first brick layer starts. */
  band_origin: number;
  /** Height of the added base in plates. The base gets no slopes. */
  base_plates: number;
}

interface Shape {
  part: number;
  size_x: number;
  size_y: number;
}

interface FillRules {
  noise: number;
  /** Group of a piece. A new piece gets a bonus when it joins two groups. */
  group_of?: (id: number) => number | undefined;
  /** Use three plates where a brick could go. */
  plates_only?: boolean;
  /** Let one piece cover cells of different colours. The cells in plain view keep their colour. */
  ignore_colour?: boolean;
}

function shapes_of(kind: PartKind): Shape[] {
  return parts_of_kind(kind)
    .flatMap((part) => {
      const { length, width } = parts[part];
      const along_x = { part, size_x: length, size_y: width };
      return length === width ? [along_x] : [along_x, { part, size_x: width, size_y: length }];
    })
    .sort((first, second) => second.size_x * second.size_y - first.size_x * first.size_y);
}

const brick_shapes = shapes_of("brick");
const plate_shapes = shapes_of("plate");
const tile_shapes = shapes_of("tile");
const side_brick = find_part("side_stud_brick", 2, 1);
const side_tile = find_part("tile", 2, 2);

export class Layout {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly layer: number;
  readonly cells: Int16Array;
  /** Piece index per cell, or -1. */
  readonly owner: Int32Array;
  /** Joint parts. Nothing removes them. */
  readonly locked = new Set<number>();
  /** Removed pieces leave a null, so that indices stay stable. */
  readonly pieces: (Piece | null)[] = [];
  /** Side tiles per brick that holds them. */
  readonly mounts = new Map<number, number[]>();
  private readonly vacant: number[] = [];

  /** `reserved` marks cells that must stay empty (1) and cells that need a square piece (2). */
  constructor(readonly grid: VoxelGrid, readonly options: LayoutOptions, private readonly reserved?: Uint8Array) {
    ({ nx: this.nx, ny: this.ny, nz: this.nz, cells: this.cells } = grid);
    this.layer = this.nx * this.ny;
    this.owner = new Int32Array(this.cells.length).fill(free);
  }

  index_of(x: number, y: number, z: number): number {
    return x < 0 || y < 0 || z < 0 || x >= this.nx || y >= this.ny || z >= this.nz ? -1 : x + this.nx * y + this.layer * z;
  }

  /** True when a slope, a side tile or an extra piece must not use this cell. */
  is_reserved(x: number, y: number, z: number): boolean {
    const index = this.index_of(x, y, z);
    return index >= 0 && !!(this.reserved?.[index] || this.grid.features?.[index]);
  }

  is_filled(x: number, y: number, z: number): boolean {
    const index = this.index_of(x, y, z);
    return index >= 0 && this.cells[index] !== empty_cell;
  }

  owner_at(x: number, y: number, z: number): number {
    const index = this.index_of(x, y, z);
    return index < 0 ? free : this.owner[index];
  }

  usable(part: number, colour: number): boolean {
    return this.options.common_only ? is_common(part, colour) || (parts[part].length <= 2 && is_available(part, colour)) : is_available(part, colour);
  }

  add(piece: Piece): number {
    const id = this.vacant.pop() ?? this.pieces.length;
    this.place(id, piece);
    return id;
  }

  remove(id: number): Piece {
    const piece = this.pieces[id]!;
    this.set_owner(piece, free);
    this.pieces[id] = null;
    this.vacant.push(id);
    const mounted = this.mounts.get(piece.mounted_on);
    if (mounted) {
      mounted.splice(mounted.indexOf(id), 1);
      if (mounted.length === 0) this.mounts.delete(piece.mounted_on);
    }
    return piece;
  }

  /** Undo a removal. The piece gets its old index again. */
  put_back(id: number, piece: Piece): void {
    this.vacant.splice(this.vacant.lastIndexOf(id), 1);
    this.place(id, piece);
  }

  private place(id: number, piece: Piece): void {
    this.pieces[id] = piece;
    this.set_owner(piece, id);
    if (piece.mounted_on < 0) return;
    const mounted = this.mounts.get(piece.mounted_on);
    if (mounted) mounted.push(id);
    else this.mounts.set(piece.mounted_on, [id]);
  }

  private set_owner(piece: Piece, id: number): void {
    for (let z = piece.z; z < piece.z + piece.size_z; z++)
      for (let y = piece.y; y < piece.y + piece.size_y; y++)
        for (let x = piece.x; x < piece.x + piece.size_x; x++) {
          if (z === piece.z && parts[piece.part].kind === "bow" && is_back_cell(piece,x,y)) continue;
          this.owner[x + this.nx * y + this.layer * z] = id;
        }
  }

  /** Visit every piece that holds this one: joined studs, side tiles, and the brick behind a side tile. */
  for_each_joined(id: number, visit: (other: number) => void): void {
    this.for_each_link(id, visit);
    this.mounts.get(id)?.forEach(visit);
    const { mounted_on } = this.pieces[id]!;
    if (mounted_on >= 0) visit(mounted_on);
  }

  /** Visit the pieces that touch the studs or the bottom of a piece, once per joined stud. */
  for_each_link(id: number, visit: (other: number) => void): void {
    const piece = this.pieces[id]!;
    if (piece.mounted_on >= 0) return;
    for (let y = piece.y; y < piece.y + piece.size_y; y++) {
      for (let x = piece.x; x < piece.x + piece.size_x; x++) {
        if (has_tube(piece, x, y)) {
          const below = this.owner_at(x, y, tube_level(piece,x,y) - 1);
          if (below >= 0 && has_stud(this.pieces[below]!, x, y)) visit(below);
        }
        if (has_stud(piece, x, y)) {
          const above = this.owner_at(x, y, piece.z + piece.size_z);
          if (above >= 0 && has_tube(this.pieces[above]!, x, y)) visit(above);
        }
      }
    }
  }

  /** Cover all free filled cells inside a box. */
  fill(low: [number, number, number], high: [number, number, number], random: Random, rules: FillRules): number[] {
    const added: number[] = [];
    const origin = this.options.band_origin;
    const first_band = Math.floor((low[2] - origin) / band_plates);
    const last_band = Math.floor((high[2] - origin) / band_plates);
    const width = high[0] - low[0] + 1;
    const depth = high[1] - low[1] + 1;
    const mask = new Int16Array(width * depth);
    for (let band = first_band; band <= last_band; band++) {
      const base = origin + band * band_plates;
      const brick_mask = new Int16Array(width * depth).fill(empty_cell);
      if (!rules.plates_only || this.options.style === "bricks") {
        for (let y = low[1]; y <= high[1]; y++)
          for (let x = low[0]; x <= high[0]; x++) brick_mask[x - low[0] + width * (y - low[1])] = this.brick_colour(x, y, base, rules);
        this.cover(brick_mask, low[0], low[1], width, depth, base, brick_shapes, 3, random, rules, added);
      }
      for (let z = Math.max(0, base); z < Math.min(this.nz, base + band_plates); z++) {
        for (const with_tiles of this.options.use_tiles ? [true, false] : [false]) {
          mask.fill(empty_cell);
          let any = false;
          for (let y = low[1]; y <= high[1]; y++) {
            for (let x = low[0]; x <= high[0]; x++) {
              const index = x + this.nx * y + this.layer * z;
              if (this.cells[index] === empty_cell || this.owner[index] !== free) continue;
              if (with_tiles && !this.can_tile(x, y, z)) continue;
              mask[x - low[0] + width * (y - low[1])] = this.cells[index];
              any = true;
            }
          }
          if (any) this.cover(mask, low[0], low[1], width, depth, z, with_tiles ? tile_shapes : plate_shapes, 1, random, rules, added);
        }
      }
    }
    return added;
  }

  /** True when a person sees this cell from a distance, and not only through a narrow gap. */
  is_in_view(x: number, y: number, z: number): boolean {
    if (this.grid.features?.[this.index_of(x, y, z)] === 2) return true;
    return view_directions.some(([step_x, step_y, step_z, distance]) => {
      for (let step = 1; step <= distance; step++) if (this.is_filled(x + step * step_x, y + step * step_y, z + step * step_z)) return false;
      return true;
    });
  }

  private can_tile(x: number, y: number, z: number): boolean {
    return z > 0 && this.owner_at(x,y,z+1) < 0 && !this.is_filled(x, y, z + 1) && this.is_filled(x, y, z - 1);
  }

  /** Colour of a brick in this cell, or empty_cell when a brick does not fit. */
  private brick_colour(x: number, y: number, base: number, rules: FillRules): number {
    let colour = hidden_cell;
    let is_fixed = false;
    for (let z = base; z < base + band_plates; z++) {
      const index = this.index_of(x, y, z);
      if (index < 0 || this.cells[index] === empty_cell || this.owner[index] !== free) return empty_cell;
      const cell = this.cells[index];
      if (cell === hidden_cell) continue;
      if (this.options.style === "bricks") {
        colour = cell;
        continue;
      }
      if (colour === cell) continue;
      if (colour === hidden_cell) {
        colour = cell;
        is_fixed = rules.ignore_colour === true && this.is_in_view(x, y, z);
        continue;
      }
      if (!rules.ignore_colour) return empty_cell;
      if (!this.is_in_view(x, y, z)) continue;
      if (is_fixed) return empty_cell;
      colour = cell;
      is_fixed = true;
    }
    return colour;
  }

  /** Cover a flat mask with rectangles. Each new piece is the best scoring one at the next free corner. */
  private cover(
    mask: Int16Array, left: number, bottom: number, width: number, depth: number, z: number,
    shapes: Shape[], height: number, random: Random, rules: FillRules, added: number[],
  ): void {
    const flip_x = random() < 0.5;
    const flip_y = random() < 0.5;
    const swap = random() < 0.5;
    const outer = swap ? width : depth;
    const inner = swap ? depth : width;
    const prefer_x = Math.floor(z / height) % 2 === 0;
    for (let first = 0; first < outer; first++) {
      for (let second = 0; second < inner; second++) {
        const raw_x = swap ? first : second;
        const raw_y = swap ? second : first;
        const x = flip_x ? width - 1 - raw_x : raw_x;
        const y = flip_y ? depth - 1 - raw_y : raw_y;
        if (mask[x + width * y] === empty_cell) continue;
        let best_score = -Infinity;
        let best: { shape: Shape; x: number; y: number; colour: number } | undefined;
        for (const shape of shapes) {
          const corner_x = flip_x ? x - shape.size_x + 1 : x;
          const corner_y = flip_y ? y - shape.size_y + 1 : y;
          if (corner_x < 0 || corner_y < 0 || corner_x + shape.size_x > width || corner_y + shape.size_y > depth) continue;
          const colour = this.rectangle_colour(mask, width, corner_x, corner_y, shape, rules, [left, bottom, z], height);
          if (colour === undefined) continue;
          const score =
            this.score(shape, left + corner_x, bottom + corner_y, z, height, rules) -
            0.7 * count_orphans(mask, width, depth, corner_x, corner_y, shape) +
            (shape.size_x !== shape.size_y && shape.size_x > shape.size_y === prefer_x ? 0.6 : 0) +
            rules.noise * random();
          if (score > best_score) {
            best_score = score;
            best = { shape, x: corner_x, y: corner_y, colour };
          }
        }
        // This colour has no small brick or tile. The plate pass covers the cell later.
        if (!best) continue;
        const { shape } = best;
        for (let row = best.y; row < best.y + shape.size_y; row++) mask.fill(empty_cell, best.x + width * row, best.x + width * row + shape.size_x);
        added.push(
          this.add({
            part: shape.part, colour: best.colour, x: left + best.x, y: bottom + best.y, z,
            size_x: shape.size_x, size_y: shape.size_y, size_z: height, facing: 0, mounted_on: -1, group: 0,
          }),
        );
      }
    }
  }

  private rectangle_colour(mask: Int16Array, width: number, x: number, y: number, shape: Shape, rules: FillRules, origin: [number, number, number], height: number): number | undefined {
    let colour = hidden_cell;
    /** Colour of the cells in plain view. No other colour can cover them. */
    let fixed = hidden_cell;
    for (let row = y; row < y + shape.size_y; row++) {
      for (let column = x; column < x + shape.size_x; column++) {
        const cell = mask[column + width * row];
        if (cell === empty_cell) return undefined;
        if (cell === hidden_cell) continue;
        if (!rules.ignore_colour) {
          if (colour !== hidden_cell && colour !== cell) return undefined;
          colour = cell;
          continue;
        }
        let in_view = false;
        if (cell !== fixed) for (let plate = 0; plate < height && !in_view; plate++) in_view = this.is_in_view(origin[0] + column, origin[1] + row, origin[2] + plate);
        if (in_view && fixed !== hidden_cell) return undefined;
        if (in_view) fixed = cell;
        colour = cell;
      }
    }
    if (fixed !== hidden_cell) colour = fixed;
    if (colour === hidden_cell) colour = this.options.filler_colour;
    return this.usable(shape.part, colour) || (shape.size_x * shape.size_y === 1 && is_available(shape.part, colour)) ? colour : undefined;
  }

  private score(shape: Shape, x: number, y: number, z: number, height: number, rules: FillRules): number {
    const below = new Set<number>();
    const groups = new Set<number | undefined>();
    for (let row = y; row < y + shape.size_y; row++) {
      for (let column = x; column < x + shape.size_x; column++) {
        const under = this.owner_at(column, row, z - 1);
        if (under >= 0 && has_stud(this.pieces[under]!, column, row)) {
          below.add(under);
          if (rules.group_of) groups.add(rules.group_of(under));
        }
        if (!rules.group_of) continue;
        const over = this.owner_at(column, row, z + height);
        if (over >= 0 && has_tube(this.pieces[over]!, column, row)) groups.add(rules.group_of(over));
      }
    }
    // Pieces from this fill have no group yet.
    groups.delete(undefined);
    const area = shape.size_x * shape.size_y;
    return Math.min(area, 16) + 1.6 * Math.min(below.size, 5) - (z > 0 && below.size === 0 ? 4 : 0) + 6 * Math.max(0, groups.size - 1);
  }

  fill_all(random: Random): void {
    if (this.options.use_special) place_glazing(this);
    if (this.options.use_slopes) {
      if (this.options.use_special) place_bows(this);
      this.place_slopes("slope");
      this.place_slopes("inverted_slope");
      if (this.options.style !== "bricks") this.place_cheese_slopes();
    }
    if (this.options.use_side_studs) this.place_side_tiles();
    this.fill([0, 0, 0], [this.nx - 1, this.ny - 1, this.nz - 1], random, { noise: 0.5 });
  }

  /** Mean source coverage of the three plates in a brick cell, 0..1. */
  private band_coverage(x: number, y: number, z: number): number {
    let sum = 0;
    for (let plate = z; plate < z + band_plates; plate++) {
      const index = this.index_of(x, y, plate);
      if (index >= 0) sum += this.grid.coverage[index];
    }
    return sum / (255 * band_plates);
  }

  private is_open(x: number, y: number, z: number): boolean {
    return !this.is_filled(x, y, z) && this.owner_at(x, y, z) === free;
  }

  /** Put 45 degree slopes where the source surface passes through a brick cell at an angle. */
  private place_slopes(kind: "slope" | "inverted_slope"): void {
    const inverted = kind === "inverted_slope";
    const shapes = parts_of_kind(kind).sort((first, second) => parts[second].length - parts[first].length);
    /** Colour of a slope in this cell, or empty_cell when it does not fit. */
    const fits = (x: number, y: number, z: number, facing: number): number => {
      const [step_x, step_y] = facing_steps[facing];
      const [back_x, back_y] = [x - step_x, y - step_y];
      const [out_x, out_y] = [x + step_x, y + step_y];
      const base = inverted ? z + 2 : z;
      if (!this.is_filled(x, y, base)) return empty_cell;
      const share = this.band_coverage(x, y, z);
      if (share < 0.3 || share > 0.85 || this.band_coverage(back_x, back_y, z) < 0.9) return empty_cell;
      let colour = this.cells[this.index_of(x, y, base)];
      if (colour === hidden_cell) return empty_cell;
      for (let plate = z; plate < z + band_plates; plate++) {
        if (this.is_reserved(x, y, plate) || this.is_reserved(back_x, back_y, plate)) return empty_cell;
        if (!this.is_filled(back_x, back_y, plate) || this.owner_at(back_x, back_y, plate) !== free || this.owner_at(x, y, plate) !== free) return empty_cell;
        const front_colour = this.cells[this.index_of(x, y, plate)];
        if (front_colour >= 0 && front_colour !== colour) return empty_cell;
        const back_colour = this.cells[this.index_of(back_x, back_y, plate)];
        if (back_colour !== hidden_cell && back_colour !== colour) return empty_cell;
        if (plate !== base && !this.is_open(out_x, out_y, plate)) return empty_cell;
      }
      if (inverted ? !this.is_open(x, y, z - 1) || z === 0 || !this.is_filled(x, y, z + band_plates) : !this.is_open(x, y, z + band_plates)) return empty_cell;
      if (!inverted && z > 0 && !this.is_filled(x, y, z - 1)) return empty_cell;
      if (this.band_coverage(out_x, out_y, z) >= share) return empty_cell;
      return colour;
    };
    for (let z = this.options.band_origin; z + band_plates <= this.nz; z += band_plates) {
      for (let facing = 0; facing < 4; facing++) {
        const along_x = facing % 2 === 1;
        for (let y = 0; y < this.ny; y++) {
          for (let x = 0; x < this.nx; x++) {
            const colour = fits(x, y, z, facing);
            if (colour === empty_cell) continue;
            for (const part of shapes) {
              const span = parts[part].length;
              if (!this.usable(part, colour) && span > 1) continue;
              if (!is_available(part, colour)) continue;
              let all = true;
              for (let offset = 1; offset < span && all; offset++) all = fits(x + (along_x ? offset : 0), y + (along_x ? 0 : offset), z, facing) === colour;
              if (!all) continue;
              const [step_x, step_y] = facing_steps[facing];
              const piece: Piece = {
                part, colour, x: Math.min(x, x - step_x), y: Math.min(y, y - step_y), z,
                size_x: along_x ? span : 2, size_y: along_x ? 2 : span, size_z: band_plates, facing: facing as Facing, mounted_on: -1, group: 0,
              };
              this.claim(piece);
              break;
            }
          }
        }
      }
    }
  }

  /** Fill the cells of a piece and add it. */
  private claim(piece: Piece): number {
    for (let z = piece.z; z < piece.z + piece.size_z; z++)
      for (let y = piece.y; y < piece.y + piece.size_y; y++)
        for (let x = piece.x; x < piece.x + piece.size_x; x++) {
          const index = this.index_of(x, y, z);
          if (this.cells[index] === empty_cell) this.cells[index] = piece.colour;
          // The slope cuts material away, so the cells next to it can become visible.
          for_each_neighbour(index, this.nx, this.ny, this.nz, (neighbour) => {
            if (this.cells[neighbour] === hidden_cell) this.cells[neighbour] = piece.colour;
          });
        }
    return this.add(piece);
  }

  /** Put small slopes on top of columns where the surface leans. */
  private place_cheese_slopes(): void {
    const single = find_part("cheese_slope", 1, 1);
    const double = find_part("cheese_slope", 2, 1);
    const column_sum = (x: number, y: number, z: number) => {
      const first = this.index_of(x, y, z);
      const second = this.index_of(x, y, z + 1);
      return ((first < 0 ? 0 : this.grid.coverage[first]) + (second < 0 ? 0 : this.grid.coverage[second])) / 255;
    };
    const fits = (x: number, y: number, z: number, facing: number): number => {
      if (this.is_reserved(x, y, z) || this.is_reserved(x, y, z + 1)) return empty_cell;
      if (z < 1 || !this.is_filled(x, y, z) || !this.is_filled(x, y, z - 1) || this.is_filled(x, y, z + 2)) return empty_cell;
      if (this.owner_at(x, y, z) !== free || this.owner_at(x, y, z + 1) !== free || this.owner_at(x, y, z + 2) !== free) return empty_cell;
      const under = this.owner_at(x, y, z - 1);
      if (under !== free && !has_stud(this.pieces[under]!, x, y)) return empty_cell;
      const colour = this.cells[this.index_of(x, y, z)];
      const upper = this.cells[this.index_of(x, y, z + 1)];
      if (colour === hidden_cell || (upper !== empty_cell && upper !== colour)) return empty_cell;
      const share = column_sum(x, y, z);
      // Two exact values mean a flat top, not a leaning surface.
      if (share % 1 === 0) return empty_cell;
      const [step_x, step_y] = facing_steps[facing];
      const low = column_sum(x + step_x, y + step_y, z);
      const high = column_sum(x - step_x, y - step_y, z);
      if (share < 0.6 || share > 1.6 || share - low < 0.35 || high - share < 0.2) return empty_cell;
      return this.is_open(x + step_x, y + step_y, z + 1) ? colour : empty_cell;
    };
    for (let z = Math.max(1, this.options.base_plates); z + 1 < this.nz; z++) {
      for (let y = 0; y < this.ny; y++) {
        for (let x = 0; x < this.nx; x++) {
          for (let facing = 0; facing < 4; facing++) {
            const colour = fits(x, y, z, facing);
            if (colour === empty_cell || !is_available(single, colour)) continue;
            const along_x = facing % 2 === 1;
            const is_double = is_available(double, colour) && fits(x + (along_x ? 1 : 0), y + (along_x ? 0 : 1), z, facing) === colour;
            this.claim({
              part: is_double ? double : single, colour, x, y, z,
              size_x: is_double && along_x ? 2 : 1, size_y: is_double && !along_x ? 2 : 1, size_z: 2, facing: facing as Facing, mounted_on: -1, group: 0,
            });
            break;
          }
        }
      }
    }
  }

  /**
   * Cover flat vertical walls with sideways 2 x 2 tiles (Studs Not On Top).
   * Each tile clips onto a brick that is five plates high. Every sixth plate stays normal and ties the wall together.
   */
  private place_side_tiles(): void {
    const period = 6;
    const height = parts[side_brick].height;
    const minimum_run = 4;
    const wall_colour = (x: number, y: number, z: number, facing: number): number => {
      const [step_x, step_y] = facing_steps[facing];
      let colour = empty_cell;
      for (let plate = z; plate <= z + height; plate++) {
        if (!this.is_filled(x, y, plate) || !this.is_filled(x - step_x, y - step_y, plate)) return empty_cell;
        if (this.owner_at(x, y, plate) !== free || this.is_reserved(x, y, plate) || this.is_reserved(x + step_x, y + step_y, plate)) return empty_cell;
        if (plate === z + height) break;
        const out = this.index_of(x + step_x, y + step_y, plate);
        if (out < 0 || this.cells[out] !== empty_cell || this.owner[out] !== free) return empty_cell;
        const cell = this.cells[this.index_of(x, y, plate)];
        if (colour !== empty_cell && cell !== colour) return empty_cell;
        colour = cell;
      }
      return colour >= 0 ? colour : empty_cell;
    };
    for (let z = this.options.band_origin; z + height < this.nz; z += period) {
      for (let facing = 0; facing < 4; facing++) {
        const along_x = facing % 2 === 1;
        const [step_x, step_y] = facing_steps[facing];
        const lines = along_x ? this.ny : this.nx;
        const count = along_x ? this.nx : this.ny;
        for (let line = 0; line < lines; line++) {
          let start = 0;
          while (start < count) {
            const colour_at = (position: number) => (position >= count ? empty_cell : along_x ? wall_colour(position, line, z, facing) : wall_colour(line, position, z, facing));
            const colour = colour_at(start);
            let end = start + 1;
            if (colour !== empty_cell) while (colour_at(end) === colour) end++;
            if (colour !== empty_cell && end - start >= minimum_run && is_available(side_tile, colour)) {
              for (let position = start; position + 1 < end; position += 2) {
                const x = along_x ? position : line;
                const y = along_x ? line : position;
                const size_x = along_x ? 2 : 1;
                const size_y = along_x ? 1 : 2;
                const holder_colour = this.usable(side_brick, colour) ? colour : this.options.filler_colour;
                const holder = this.add({
                  part: side_brick, colour: is_available(side_brick, holder_colour) ? holder_colour : 0, x, y, z, size_x, size_y, size_z: height, facing: facing as Facing, mounted_on: -1, group: 0,
                });
                this.add({ part: side_tile, colour, x: x + step_x, y: y + step_y, z, size_x, size_y, size_z: height, facing: facing as Facing, mounted_on: holder, group: 0 });
              }
            }
            start = end;
          }
        }
      }
    }
  }
}

/** Count free cells next to a rectangle that would lose their last free neighbour. */
function count_orphans(mask: Int16Array, width: number, depth: number, x: number, y: number, shape: Shape): number {
  const inside = (column: number, row: number) => column >= x && column < x + shape.size_x && row >= y && row < y + shape.size_y;
  const is_free = (column: number, row: number) =>
    column >= 0 && row >= 0 && column < width && row < depth && !inside(column, row) && mask[column + width * row] !== empty_cell;
  let orphans = 0;
  const check = (column: number, row: number) => {
    if (!is_free(column, row)) return;
    if (!is_free(column - 1, row) && !is_free(column + 1, row) && !is_free(column, row - 1) && !is_free(column, row + 1)) orphans++;
  };
  for (let column = x; column < x + shape.size_x; column++) {
    check(column, y - 1);
    check(column, y + shape.size_y);
  }
  for (let row = y; row < y + shape.size_y; row++) {
    check(x - 1, row);
    check(x + shape.size_x, row);
  }
  return orphans;
}

/** True when the cell is on the tall side of a slope. */
export function is_back_cell(piece: Piece, x: number, y: number): boolean {
  switch (piece.facing) {
    case 0: return x === piece.x;
    case 1: return y === piece.y;
    case 2: return x === piece.x + piece.size_x - 1;
    case 3: return y === piece.y + piece.size_y - 1;
  }
}

/** True when the piece has a stud on top of this cell. */
export function has_stud(piece: Piece, x: number, y: number): boolean {
  switch (parts[piece.part].kind) {
    case "tile":
    case "round_tile":
    case "grille":
    case "bow":
    case "cheese_slope":
    case "turntable_base":
    case "pin":
    case "wheel":
    case "tyre":
    case "wheel_bush":
    case "wheel_axle":
    case "bush":
    case "axle": return false;
    case "slope": return is_back_cell(piece, x, y);
    case "panel": return piece.size_z === 6;
    case "windscreen": {
      const across = piece.facing % 2 === 0 ? y-piece.y : x-piece.x;
      return is_back_cell(piece,x,y) && (across === 0 || across === 3);
    }
    case "corner":
    case "wedge": return !cut_corner(piece,x,y);
    default: return true;
  }
}

/** True when the bottom of the piece can hold a stud in this cell. */
export function has_tube(piece: Piece, x: number, y: number): boolean {
  // The base of a turntable carries the top, so the top has no free tubes.
  if (piece.mounted_on >= 0) return false;
  const kind = parts[piece.part].kind;
  if (kind === "corner" || kind === "wedge") return !cut_corner(piece,x,y);
  if (kind === "arch") return piece.size_x === 3 ? x !== piece.x+1 : y !== piece.y+1;
  return kind !== "inverted_slope" || is_back_cell(piece, x, y);
}

export function tube_level(piece: Piece, x: number, y: number): number {
  return piece.z + Number(parts[piece.part].kind === "bow" && is_back_cell(piece,x,y));
}
