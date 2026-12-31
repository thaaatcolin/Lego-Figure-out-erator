import { estimate_unit_cost, is_common, parts } from "./catalog";
import { bom_cost, make_bom } from "./exports";
import { inventory_map, purchase_list, stock_key } from "./inventory";
import { plan_steps } from "./sequence";
import { analyse_stability, build_joints } from "./stability";
import type { Joint } from "./stability";
import type { BrickModel, DesignParameters, GenerationResult, Piece } from "./types";

interface Replacement { id: number; pieces: Piece[] }

/** Trade a missing rectangular part for two shorter ones or a stack of three plates.
 * Reserve inventory for exact matches first. Never take a part already used elsewhere. */
function proposals(result: GenerationResult, params: DesignParameters): Replacement[] {
  const { model } = result;
  const { pieces } = model;
  const left = inventory_map(params.inventory);
  const keep = new Set(result.repaired_pieces);
  const links = build_joints(model);
  const missing: number[] = [];
  pieces.forEach((p, id) => {
    const key = stock_key(p.part, p.colour), n = left.get(key) ?? 0;
    if (n) left.set(key, n - 1);
    else if (p.mounted_on < 0 && ["brick", "plate", "tile"].includes(parts[p.part].kind)) missing.push(id);
    if (p.mounted_on >= 0) keep.add(p.mounted_on);
    // Keep wheel mounting plates and the stud pattern at the removable seam intact.
    for (const { other } of links[id]) if (p.wheel_set !== undefined || p.section !== pieces[other].section) {
      keep.add(id);
      keep.add(other);
    }
  });
  const price = (p: Piece) => estimate_unit_cost(p.part, p.colour);
  const changes: Replacement[] = [];
  const rectangle = (kind: string, w: number, d: number) => parts.findIndex(p =>
    p.kind === kind && p.length === Math.max(w, d) && p.width === Math.min(w, d));
  const fits = (part: number, colour: number, n: number) =>
    part >= 0 && (left.get(stock_key(part, colour)) ?? 0) >= n &&
    (params.colour_mode !== "common" || parts[part].length <= 2 || is_common(part, colour));
  let capacity = Math.max(0, Math.min(Math.ceil(pieces.length * 0.18), 50000 - pieces.length));
  let budget = params.sizing === "cost" ? Math.max(0, params.max_cost - result.cost) : Infinity;
  for (const id of missing.sort((a, b) => price(pieces[b]) - price(pieces[a]))) {
    if (!capacity) break;
    if (keep.has(id)) continue;
    const p = pieces[id], { size_x: w, size_y: d, colour } = p;
    const { kind } = parts[p.part];
    const candidates: Piece[][] = [];
    if (kind === "brick" && params.piece_style !== "bricks" && capacity >= 2) {
      const plate = rectangle("plate", w, d);
      if (fits(plate, colour, 3)) candidates.push([0, 1, 2].map(dz => ({ ...p, part: plate, size_z: 1, z: p.z + dz })));
    }
    for (const x of [w >= d, w < d]) {
      const length = x ? w : d;
      for (let k = Math.floor(length / 2); k >= 1; k--) {
        const a = rectangle(kind, x ? k : w, x ? d : k);
        const b = rectangle(kind, x ? w - k : w, x ? d : d - k);
        if (!fits(a, colour, a === b ? 2 : 1) || !fits(b, colour, 1)) continue;
        candidates.push([
          { ...p, part: a, size_x: x ? k : w, size_y: x ? d : k },
          { ...p, part: b, x: p.x + (x ? k : 0), y: p.y + (x ? 0 : k), size_x: x ? w - k : w, size_y: x ? d : d - k },
        ]);
      }
    }
    for (const option of candidates) {
      const extra = option.reduce((sum, item) => sum + price(item), 0) - price(p);
      if (extra > budget + 1e-8) continue;
      budget -= extra;
      capacity -= option.length - 1;
      for (const item of option) {
        const key = stock_key(item.part, item.colour);
        left.set(key, left.get(key)! - 1);
      }
      changes.push({ id, pieces: option });
      break;
    }
  }
  return changes;
}

function halves_connected(model: BrickModel, links: Joint[][]): boolean {
  if (!model.pieces.some(p => p.section)) return true;
  for (const lid of [false, true]) {
    const ids = model.pieces.flatMap((p, i) => !!p.section === lid ? [i] : []);
    const seen = new Set([ids[0]]);
    for (const id of seen) for (const { other } of links[id]) if (!!model.pieces[other].section === lid) seen.add(other);
    if (seen.size !== ids.length) return false;
  }
  return true;
}

/** After repairs, try disjoint substitutions in batches. Split rejected batches to retain
 * useful changes elsewhere. Keep every original piece index stable for mounts and repairs. */
export function use_stock(result: GenerationResult, params: DesignParameters): GenerationResult {
  if (!params.inventory.length || !params.use_inventory || !result.stability.connected || result.model.joints.length) return result;
  const options = proposals(result, params);
  if (!options.length) return result;
  const original = result.model.pieces;
  const allowed_weak = new Set(result.stability.weak_joints.map(([a,b]) => Math.min(a,b) + "/" + Math.max(a,b)));
  let pieces = original, stability = result.stability;
  let attempts = 0, changes = 0;
  const max_checks = Math.max(3, Math.min(30, Math.floor(60000 / original.length)));
  function consider(batch: Replacement[]): void {
    if (++attempts > max_checks) return;
    const next = pieces.slice();
    for (const { id, pieces: [first, ...extra] } of batch) {
      next[id] = first;
      next.push(...extra);
    }
    const model = { ...result.model, pieces: next };
    const links = build_joints(model);
    const report = analyse_stability(model, links);
    if (report.connected && report.score >= stability.score && report.weak_joints.length <= stability.weak_joints.length &&
        report.weak_joints.every(([a,b]) => allowed_weak.has(Math.min(a,b) + "/" + Math.max(a,b))) &&
        report.balance_margin_mm >= Math.min(0, stability.balance_margin_mm) && halves_connected(model, links)) {
      changes += batch.length;
      pieces = next;
      stability = report;
    } else if (batch.length > 1) {
      const mid = Math.floor(batch.length / 2);
      consider(batch.slice(0, mid));
      consider(batch.slice(mid));
    }
  }
  consider(options);
  if (!changes) return result;
  const model = { ...result.model, pieces };
  const bom = make_bom(pieces);
  const savings = purchase_list(result.bom, params.inventory).cost - purchase_list(bom, params.inventory).cost;
  if (savings <= 0) return result;
  const counts = new Map<number, number>();
  for (const p of pieces) counts.set(p.colour, 1 + (counts.get(p.colour) ?? 0));
  return {
    ...result, model, stability, bom, cost: bom_cost(bom),
    palette: result.palette.map(row => ({ ...row, pieces: counts.get(row.colour) ?? 0 })),
    root: plan_steps(model, build_joints(model), params.pieces_per_step),
    notes: [...result.notes, "Used same-color parts from your inventory in " + changes + (changes === 1 ? " spot" : " spots") +
      ". Added " + (pieces.length - original.length) + " pieces to save an estimated $" + savings.toFixed(2) + " in purchases."],
  };
}
