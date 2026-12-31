import { estimate_unit_cost, is_available, is_common, parts } from "./catalog";
import { analyse_stability, build_joints } from "./stability";
import type { Joint } from "./stability";
import type { BrickModel, DesignParameters, Piece, StabilityReport } from "./types";

interface Change {
  old: [number, number];
  pieces: Piece[];
  extra_cost: number;
}

interface Plan {
  model: BrickModel;
  stability: StabilityReport;
  links: Joint[][];
  cost: number;
}

/** Find the overhang that relies on a single connection. The stability
 * traversal starts on the table, so the second end is the suspended one. */
function suspended(pieces: Piece[], links: Joint[][], [parent, child]: number[]): Set<number> {
  const ids = new Set([child]);
  for (const id of ids) {
    for (const { other } of links[id]) if (other !== parent && pieces[other].section === pieces[child].section) ids.add(other);
  }
  return ids;
}

function regular(piece: Piece): boolean {
  const kind = parts[piece.part].kind;
  return kind === "brick" || kind === "plate";
}

const shapes = parts.flatMap(({ kind, length, width, height }, part) => {
  if (kind !== "brick" && kind !== "plate") return [];
  const aligned = { part, w: length, d: width, height };
  return width === length ? [aligned] : [aligned, { part, w: width, d: length, height }];
}).sort((a, b) => b.w * b.d - a.w * a.d);

/** A longer piece across the seam ties an overhang back to the main structure.
 * Keep the other layers of a taller neighbour with matching plates. */
function tie_pair(a: Piece, b: Piece, parameters: DesignParameters): Piece[] | undefined {
  if (a.colour !== b.colour || a.section !== b.section || !regular(b)) return;
  const along_x = a.x + a.size_x === b.x || b.x + b.size_x === a.x;
  const along_y = a.y + a.size_y === b.y || b.y + b.size_y === a.y;
  if (!along_x && !along_y) return;
  // In local coordinates u crosses the seam and v runs along it.
  const box = (p: Piece) => along_x
    ? { u: p.x, v: p.y, w: p.size_x, d: p.size_y, z: p.z, top: p.z + p.size_z }
    : { u: p.y, v: p.x, w: p.size_y, d: p.size_x, z: p.z, top: p.z + p.size_z };
  const [first, second] = [box(a), box(b)].sort((l, r) => l.u - r.u);
  const low = Math.max(first.v, second.v);
  const high = Math.min(first.v + first.d, second.v + second.d);
  if (low >= high) return;
  const pieces: Piece[] = [];
  const size_z = first.z === second.z && a.size_z === 3 && b.size_z === 3 ? 3 : 1;
  if (size_z === 1 && parameters.piece_style === "bricks") return;
  // Partition each rectangle into catalog parts. Only common layers can cross
  // the seam. A leftover strip on either side stays within its old footprint.
  function cover(u: number, v: number, w: number, d: number, z: number): boolean {
    if (!w || !d) return true;
    if (pieces.length >= 8) return false;
    const shape = shapes.find((s) =>
      s.w <= w && s.d <= d && s.height === size_z && is_available(s.part, a.colour) &&
      (parameters.colour_mode !== "common" || parts[s.part].length <= 2 || is_common(s.part, a.colour)));
    if (!shape) return false;
    pieces.push({
      ...a, part: shape.part, x: along_x ? u : v, y: along_x ? v : u, z,
      size_x: along_x ? shape.w : shape.d, size_y: along_x ? shape.d : shape.w, size_z,
    });
    return cover(u + shape.w, v, w - shape.w, shape.d, z) && cover(u, v + shape.d, w, d - shape.d, z);
  }
  for (let z = Math.min(a.z, b.z); z < Math.max(first.top, second.top); z += size_z) {
    const both = z >= Math.max(a.z, b.z) && z < Math.min(first.top, second.top);
    if (both && !cover(first.u, low, first.w + second.w, high - low, z)) return;
    for (const p of [first, second]) {
      if (z < p.z || z >= p.top) continue;
      if (both) {
        if (!cover(p.u, p.v, p.w, low - p.v, z) || !cover(p.u, high, p.w, p.v + p.d - high, z)) return;
      } else if (!cover(p.u, p.v, p.w, p.d, z)) return;
    }
  }
  const seam = second.u;
  const crosses = (p: Piece) => along_x ? p.x < seam && p.x + p.size_x > seam : p.y < seam && p.y + p.size_y > seam;
  return pieces.some(crosses) ? pieces : undefined;
}

const price = (p: Piece) => estimate_unit_cost(p.part, p.colour);

/** Look all along the free branch, since a second attachment can be many
 * plates away from the overloaded joint. Only accept improvements after
 * recomputing the complete attachment graph and the resulting loads. */
export function brace_overhangs(plan: Plan, parameters: DesignParameters): Plan {
  const { model } = plan;
  if (!plan.stability.connected || !plan.stability.weak_joints.length || model.joints.length ||
      model.pieces.some((p) => (p.mounted_on >= 0 && p.wheel_set === undefined) || p.group !== 0)) return plan;
  // Every trial visits the entire model. Limit both scans and full graph checks.
  let scans = 2_000_000;
  let trials = Math.min(32, Math.floor(150_000 / model.pieces.length));
  while (plan.stability.weak_joints.length && trials > 0 && scans > 0) {
    const pieces = plan.model.pieces;
    const changes: Change[] = [];
    const seen = new Set<number>();
    scan: for (const joint of plan.stability.weak_joints) {
      const ids = suspended(pieces,plan.links, joint);
      for (const i of ids) {
        const a = pieces[i];
        if (!regular(a)) continue;
        for (let j = 0; j < pieces.length; j++) {
          if (--scans < 0) break scan;
          const b = pieces[j];
          if (b.z >= a.z + a.size_z || b.z + b.size_z <= a.z || ids.has(j)) continue;
          const key = Math.min(i, j) * pieces.length + Math.max(i, j);
          if (seen.has(key)) continue;
          const next = tie_pair(a, b, parameters);
          if (!next) continue;
          seen.add(key);
          const extra_cost = next.reduce((sum, p) => sum + price(p), 0) - price(a) - price(b);
          if (parameters.sizing === "cost" && plan.cost + extra_cost > parameters.max_cost + 1e-6) continue;
          changes.push({ old: [i, j], pieces: next, extra_cost });
        }
      }
    }
    changes.sort((a, b) => a.pieces.length - b.pieces.length || a.extra_cost - b.extra_cost);
    let accepted = false;
    for (const change of changes) {
      if (--trials < 0) break;
      const [i, j] = change.old;
      const kept = pieces.filter((_, id) => id !== i && id !== j).map(p => {
        // Wheel anchors are never ordinary bricks. Keep the mount chain intact if its indices shift.
        const anchor = p.mounted_on - Number(i < p.mounted_on) - Number(j < p.mounted_on);
        return anchor === p.mounted_on ? p : { ...p, mounted_on: anchor };
      });
      const candidate = { ...plan.model, pieces: [...kept, ...change.pieces] };
      const links = build_joints(candidate);
      const stability = analyse_stability(candidate, links);
      if (!stability.connected || stability.weak_joints.length >= plan.stability.weak_joints.length ||
          stability.score < plan.stability.score || stability.balance_margin_mm < 0) continue;
      plan = { model: candidate, stability, links, cost: plan.cost + change.extra_cost };
      accepted = true;
      break;
    }
    if (!accepted) break;
  }
  return plan;
}
