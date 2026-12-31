import { is_available, parts } from "./catalog";
import { bom_cost, make_bom } from "./exports";
import type { GenerationResult, Piece } from "./types";
import type { BrickEdits } from "../input/project";

/** A piece and its colour before a change. */
export type PieceColour = [piece: number, colour: number];

/** Order in the generated array may change even when the physical piece stays in place. */
export function piece_key(p: Piece): string {
  return [parts[p.part].rebrickable, p.x, p.y, p.z, p.size_x, p.size_y, p.size_z, p.facing, p.group, p.section ?? "", p.wheel_set ?? ""].join("/");
}

export function replay_edits(result: GenerationResult, edits: BrickEdits) {
  const ids = new Map(result.model.pieces.map((p, i) => [piece_key(p), i]));
  const painted: PieceColour[] = [];
  const selected: number[] = [];
  for (const [key, colour] of edits.painted) {
    const id = ids.get(key);
    if (id !== undefined && is_available(result.model.pieces[id].part, colour)) painted.push([id, colour]);
  }
  for (const key of edits.selected) {
    const id = ids.get(key);
    if (id !== undefined) selected.push(id);
  }
  if (painted.length) restore_colours(result, painted);
  return { painted, selected, lost: edits.painted.length - painted.length };
}

/**
 * Change the colour of finished pieces. The layout stays the same, so a piece changes only when its part exists in that colour.
 * Returns the old colours of the changed pieces.
 */
export function recolour_pieces(result: GenerationResult, ids: Iterable<number>, colour: number): PieceColour[] {
  const { pieces } = result.model;
  const before: PieceColour[] = [];
  for (const id of ids) {
    if (pieces[id].colour === colour || !is_available(pieces[id].part, colour)) continue;
    before.push([id, pieces[id].colour]);
    pieces[id].colour = colour;
  }
  update_parts(result);
  return before;
}

export function restore_colours(result: GenerationResult, before: PieceColour[]): void {
  for (const [id, colour] of before) result.model.pieces[id].colour = colour;
  update_parts(result);
}

/** The parts list, the cost and the colour counts follow the pieces. */
function update_parts(result: GenerationResult): void {
  const counts = new Map<number, number>();
  for (const { colour } of result.model.pieces) counts.set(colour, (counts.get(colour) ?? 0) + 1);
  result.bom = make_bom(result.model.pieces);
  result.cost = bom_cost(result.bom);
  result.palette = result.palette.map((entry) => ({ ...entry, pieces: counts.get(entry.colour) ?? 0 }));
}
