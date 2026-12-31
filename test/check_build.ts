import { is_available, parts } from "../src/core/catalog";
import { check_wheels } from "./wheel_clearance";
import type { Assembly, GenerationResult, Piece } from "../src/core/types";

/** Parts that sit inside the hole of another part. */
const inserted_kinds = ["turntable_top", "pin", "bush", "axle", "wheel", "tyre", "wheel_bush", "wheel_axle"];
const smooth_kinds = ["tile", "round_tile", "grille", "bow", "cheese_slope", "turntable_base", ...inserted_kinds.filter(k=>k!=="turntable_top")];

/**
 * Checks a finished build without the layout code. Returns a list of problems.
 * This file repeats the stud rules on purpose, so that one mistake cannot hide in both places.
 */
export function check_build({ model, root, bom }: GenerationResult): string[] {
  const problems: string[] = check_wheels(model);
  const owner = new Map<string, number>();
  const cell = (x: number, y: number, z: number) => `${x},${y},${z}`;
  model.pieces.forEach((piece, id) => {
    const part = parts[piece.part];
    if (!is_available(piece.part, piece.colour)) problems.push(`piece ${id}: ${part.name} does not exist in colour ${piece.colour}`);
    const footprint = [piece.size_x, piece.size_y].sort().join("x");
    const is_inserted = inserted_kinds.includes(part.kind);
    if (piece.mounted_on >= 0 && !is_inserted) {
      if (footprint !== "1x2" || piece.size_z !== 5 || part.kind !== "tile") problems.push(`piece ${id}: wrong side tile`);
    } else if (footprint !== [part.length, part.width].sort().join("x") || piece.size_z !== part.height) problems.push(`piece ${id}: size does not match ${part.name}`);
    for_each_cell(piece, (x, y, z) => {
      if (x < 0 || y < 0 || z < 0 || x >= model.nx || y >= model.ny || z >= model.nz) problems.push(`piece ${id}: outside the model`);
      if (is_inserted) return;
      if (owner.has(cell(x, y, z))) problems.push(`piece ${id}: overlaps piece ${owner.get(cell(x, y, z))}`);
      owner.set(cell(x, y, z), id);
    });
  });

  const links = model.pieces.map(() => new Set<number>());
  model.pieces.forEach((piece, id) => {
    const { kind } = parts[piece.part];
    if (piece.mounted_on >= 0 && kind !== "turntable_top") {
      const holder = model.pieces[piece.mounted_on];
      if (inserted_kinds.includes(kind)) {
        if (Math.abs(holder.x - piece.x) > 1 || Math.abs(holder.y - piece.y) > 1) problems.push(`piece ${id}: wrong holder`);
      } else if (parts[holder.part].kind !== "side_stud_brick" || Math.abs(holder.x - piece.x) + Math.abs(holder.y - piece.y) !== 1 || holder.z !== piece.z) problems.push(`piece ${id}: wrong holder`);
      links[id].add(piece.mounted_on);
      links[piece.mounted_on].add(id);
      return;
    }
    for (const [x, y] of studs(piece)) {
      const above = owner.get(cell(x, y, piece.z + piece.size_z));
      if (above === undefined || !tubes(model.pieces[above]).some(([tube_x, tube_y]) => tube_x === x && tube_y === y)) continue;
      if (model.pieces[above].group !== piece.group) problems.push(`piece ${id}: locks a moving group with a stud`);
      links[id].add(above);
      links[above].add(id);
    }
  });
  for (const { link: [first, second] } of model.joints) {
    links[first].add(second);
    links[second].add(first);
  }
  const reached = new Set([0]);
  const queue = [0];
  while (queue.length > 0) for (const other of links[queue.pop()!]) if (!reached.has(other)) { reached.add(other); queue.push(other); }
  if (reached.size !== model.pieces.length) problems.push(`${model.pieces.length - reached.size} pieces do not hold to the first piece`);

  check_assembly(model.pieces, root, links, problems);
  const placed = count_pieces(root);
  if (placed.length !== model.pieces.length || new Set(placed).size !== placed.length) problems.push(`steps place ${placed.length} pieces, the model has ${model.pieces.length}`);
  if (bom.reduce((sum, line) => sum + line.quantity, 0) !== model.pieces.length) problems.push("the parts list has a wrong total");
  return problems;
}

function count_pieces(assembly: Assembly): number[] {
  return assembly.steps.flatMap((step) => [...step.pieces, ...step.sub_assemblies.flatMap(count_pieces)]);
}

/** Every unit must rest on the table or join a placed piece, and must have a clear path from above. */
function check_assembly(pieces: Piece[], assembly: Assembly, links: Set<number>[], problems: string[]): void {
  // A moving group that joins later can hang below the table level of this assembly.
  const carried = assembly.steps.flatMap((step) => step.sub_assemblies.flatMap((child) => (pieces[child.all_pieces[0]].group === pieces[assembly.all_pieces[0]].group ? [] : child.all_pieces)));
  const base = Math.min(...assembly.all_pieces.filter((id) => !carried.includes(id)).map((id) => pieces[id].z));
  const placed = new Set<number>();
  const column_top = new Map<string, number>();
  /** Group of the highest piece in each column, and the lowest side of that piece. */
  const roof = new Map<string, Piece>();
  // A hand can reach below a moving part when three bricks of free height are there.
  const has_hand_space = (piece: Piece, x: number, y: number) => {
    const over = roof.get(`${x},${y}`);
    return over !== undefined && over.group !== piece.group && over.z - (piece.z + piece.size_z) >= 9;
  };
  const place = (unit: number[], from_side: boolean) => {
    const on_table = unit.some((id) => pieces[id].z === base);
    if (!on_table && !unit.some((id) => [...links[id]].some((other) => placed.has(other)))) problems.push(`assembly ${assembly.id}: piece ${unit[0]} floats when placed`);
    for (const id of unit) {
      if (!from_side && pieces[id].mounted_on < 0 && !inserted_kinds.includes(parts[pieces[id].part].kind)) for_each_cell(pieces[id], (x, y, z) => {
        if ((column_top.get(`${x},${y}`) ?? 0) > z && !has_hand_space(pieces[id], x, y)) problems.push(`assembly ${assembly.id}: piece ${id} is blocked from above`);
      });
    }
    for (const id of unit) {
      placed.add(id);
      if (!inserted_kinds.includes(parts[pieces[id].part].kind)) for_each_cell(pieces[id], (x, y, z) => {
        if ((column_top.get(`${x},${y}`) ?? 0) > z) return;
        column_top.set(`${x},${y}`, z + 1);
        roof.set(`${x},${y}`, pieces[id]);
      });
    }
  };
  for (const step of assembly.steps) {
    for (const child of step.sub_assemblies) {
      check_assembly(pieces, child, links, problems);
      place(count_pieces(child), child.attach_from_side);
    }
    for (const id of step.pieces) place([id], false);
  }
}

function for_each_cell(piece: Piece, visit: (x: number, y: number, z: number) => void): void {
  for (let z = piece.z; z < piece.z + piece.size_z; z++)
    for (let y = piece.y; y < piece.y + piece.size_y; y++) for (let x = piece.x; x < piece.x + piece.size_x; x++) {
      if (parts[piece.part].kind === "bow" && z === piece.z && back_row(piece).some(([a,b])=>a===x && b===y)) continue;
      visit(x, y, z);
    }
}

function footprint(piece: Piece): [number, number][] {
  const cells: [number, number][] = [];
  for (let y = piece.y; y < piece.y + piece.size_y; y++) for (let x = piece.x; x < piece.x + piece.size_x; x++) cells.push([x, y]);
  if (["corner","wedge"].includes(parts[piece.part].kind)) cells.splice([3,2,0,1][piece.facing],1);
  return cells;
}

/** Cells on the high side: the row farthest along the opposite of the facing direction. */
function back_row(piece: Piece): [number, number][] {
  const [step_x, step_y] = [[1, 0], [0, 1], [-1, 0], [0, -1]][piece.facing];
  const depth = ([x, y]: [number, number]) => x * step_x + y * step_y;
  const lowest = Math.min(...footprint(piece).map(depth));
  return footprint(piece).filter((spot) => depth(spot) === lowest);
}

function studs(piece: Piece): [number, number][] {
  const { kind } = parts[piece.part];
  if (smooth_kinds.includes(kind)) return [];
  if (kind==="panel" && piece.size_z===3) return [];
  if (kind==="windscreen") {
    const row=back_row(piece);
    return [row[0],row.at(-1)!];
  }
  return kind === "slope" ? back_row(piece) : footprint(piece);
}

function tubes(piece: Piece): [number, number][] {
  if (piece.mounted_on >= 0 || inserted_kinds.includes(parts[piece.part].kind)) return [];
  if (parts[piece.part].kind==="arch") return [footprint(piece)[0], footprint(piece)[2]];
  return parts[piece.part].kind === "inverted_slope" ? back_row(piece) : footprint(piece);
}
