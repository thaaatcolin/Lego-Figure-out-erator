import { find_part, is_available, parts } from "./catalog";
import { has_stud, has_tube, Layout } from "./layout";
import type { Random } from "./random";
import { analyse_stability, build_joints } from "./stability";
import { empty_cell } from "./types";
import type { Piece } from "./types";

/** Pieces that a local search can visit before it gives up. */
const search_limit = 3000;

/** Groups of pieces that hold each other. A change of a few pieces costs the same in a small and in a large model. */
export class PieceGroups {
  /** Number of separate groups. */
  count = 0;
  /** The largest group. */
  main = 0;
  /** Pieces of the parts that split off since the last call of `take_split`. */
  private split_pieces: number[] = [];
  /** First label per piece. -1 for removed and new pieces. */
  private readonly labels: number[] = [];
  /** Label that each label joined. */
  private readonly joined: number[] = [];
  private readonly sizes: number[] = [];

  /** The table does not count as a joint. */
  constructor(private readonly layout: Layout) {
    for (let id = 0; id < layout.pieces.length; id++) this.labels.push(-1);
    for (let start = 0; start < this.labels.length; start++) {
      if (this.labels[start] >= 0 || !layout.pieces[start]) continue;
      const members = [start];
      const label = this.add_label();
      this.labels[start] = label;
      for (let head = 0; head < members.length; head++) {
        layout.for_each_joined(members[head], (other) => {
          if (this.labels[other] >= 0) return;
          this.labels[other] = label;
          members.push(other);
        });
      }
      this.sizes[label] = members.length;
      if (members.length > this.sizes[this.main]) this.main = label;
      this.count++;
    }
  }

  /** Group of a piece, or undefined for a new piece. */
  readonly group_of = (id: number): number | undefined => {
    const label = this.labels[id] ?? -1;
    return label < 0 ? undefined : this.find(label);
  };

  take_split(): number[] {
    const pieces = this.split_pieces;
    this.split_pieces = [];
    return pieces;
  }

  size_of(group: number): number {
    return this.sizes[group];
  }

  get piece_count(): number {
    return this.sizes.reduce((sum, size, label) => (this.joined[label] === label ? sum + size : sum), 0);
  }

  /** Forget a piece just before or after its removal. */
  forget(id: number): void {
    const group = this.group_of(id);
    if (group === undefined) return;
    this.sizes[group]--;
    this.labels[id] = -1;
    if (this.sizes[group] === 0) this.count--;
  }

  /**
   * Compare the groups after a local change. `touched` lists the pieces that held a removed piece.
   * Returns undefined when the search is too long. Nothing changes until `commit` runs.
   */
  compare(removed: number[], touched: Iterable<number>, added: number[]): { change: number; commit: () => void } | undefined {
    const { layout } = this;
    const cluster_of = new Map<number, number>();
    const parents: number[] = [];
    const queues: number[][] = [];
    const find = (cluster: number): number => {
      while (parents[cluster] !== cluster) cluster = parents[cluster] = parents[parents[cluster]];
      return cluster;
    };
    const unite = (first: number, second: number) => {
      let [keep, drop] = [find(first), find(second)];
      if (keep === drop) return;
      if (queues[keep].length < queues[drop].length) [keep, drop] = [drop, keep];
      parents[drop] = keep;
      for (const id of queues[drop]) queues[keep].push(id);
      queues[drop] = [];
    };
    const enter = (id: number): number => {
      let cluster = cluster_of.get(id);
      if (cluster === undefined) {
        cluster = parents.length;
        parents.push(cluster);
        queues.push([id]);
        cluster_of.set(id, cluster);
      }
      return cluster;
    };
    const new_ids = new Set(added);
    for (const id of touched) enter(id);
    for (const id of added) {
      const own = enter(id);
      layout.for_each_joined(id, (other) => unite(own, enter(other)));
    }
    // New pieces are complete now. Only older pieces need a search.
    for (const queue of queues) {
      const old = queue.filter((id) => !new_ids.has(id));
      queue.length = 0;
      queue.push(...old);
    }
    const groups_before = new Set<number>();
    for (const id of removed) groups_before.add(this.group_of(id)!);
    /** Clusters that hold pieces of each earlier group. */
    const starts = new Map<number, number[]>();
    for (const [id, cluster] of cluster_of) {
      const group = this.group_of(id);
      if (group === undefined || new_ids.has(id)) continue;
      groups_before.add(group);
      const list = starts.get(group);
      if (list) list.push(cluster);
      else starts.set(group, [cluster]);
    }
    // Search from all the parts of a divided group at the same time, until they meet or one of them ends.
    let visited = 0;
    for (;;) {
      const active = new Set<number>();
      for (const list of starts.values()) {
        const open = new Set(list.map(find).filter((cluster) => queues[cluster].length > 0));
        // One part can stay open when all the others are complete.
        if (open.size > 1) for (const cluster of open) active.add(cluster);
      }
      if (active.size === 0) break;
      for (const start of active) {
        for (let turn = 0; turn < 12; turn++) {
          const cluster = find(start);
          const id = queues[cluster].pop();
          if (id === undefined) break;
          if (++visited > search_limit) return undefined;
          layout.for_each_joined(id, (other) => {
            const known = cluster_of.get(other);
            if (known !== undefined) unite(cluster, known);
            else {
              const target = find(cluster);
              cluster_of.set(other, target);
              queues[target].push(other);
            }
          });
        }
      }
    }
    const clusters = new Set([...cluster_of.values()].map(find));
    const change = clusters.size - groups_before.size;
    const commit = () => {
      for (const id of removed) {
        const group = this.group_of(id)!;
        this.sizes[group]--;
        this.labels[id] = -1;
      }
      const members = new Map<number, number[]>();
      for (const [id, cluster] of cluster_of) {
        const root = find(cluster);
        const list = members.get(root);
        if (list) list.push(id);
        else members.set(root, [id]);
      }
      const split = new Set<number>();
      for (const list of starts.values()) if (new Set(list.map(find)).size > 1) for (const cluster of list) split.add(find(cluster));
      for (const [cluster, list] of members) {
        // A finished search lists every piece, so the part can get its own label.
        if (split.has(cluster) && queues[cluster].length === 0) {
          const label = this.add_label();
          for (const id of list) {
            const group = this.group_of(id);
            if (group !== undefined) this.sizes[group]--;
            this.labels[id] = label;
          }
          this.sizes[label] = list.length;
          this.split_pieces.push(...list);
          continue;
        }
        let group = -1;
        for (const id of list) {
          const own = this.group_of(id);
          if (own === undefined) continue;
          if (group < 0) group = own;
          else group = this.join(group, own);
        }
        if (group < 0) group = this.add_label();
        for (const id of list) {
          if (this.group_of(id) !== undefined) continue;
          this.labels[id] = group;
          this.sizes[group]++;
        }
      }
      this.count += change;
      this.main = this.find(this.main);
      for (const cluster of members.values()) {
        const group = this.group_of(cluster[0])!;
        if (this.sizes[group] > this.sizes[this.main]) this.main = group;
      }
    };
    return { change, commit };
  }

  private add_label(): number {
    this.sizes.push(0);
    return this.joined.push(this.joined.length) - 1;
  }

  private find(label: number): number {
    const { joined } = this;
    while (joined[label] !== label) label = joined[label] = joined[joined[label]];
    return label;
  }

  private join(first: number, second: number): number {
    if (first === second) return first;
    const [keep, drop] = this.sizes[first] >= this.sizes[second] ? [first, second] : [second, first];
    this.joined[drop] = keep;
    this.sizes[keep] += this.sizes[drop];
    return keep;
  }
}

export interface RepairResult {
  joined: boolean;
  added_supports: number;
  removed_pieces: number;
}

type Contact = [number, number, number];
/** Stop the repair after this many rounds in sequence without a result. */
const most_failures = 2500;

/**
 * Rebuild small areas until all pieces form one body.
 * Later attempts use stronger measures: plates in place of bricks, then colour changes, then extra pieces.
 */
export function repair_connections(layout: Layout, random: Random, max_rounds: number): RepairResult {
  const result: RepairResult = { joined: false, added_supports: 0, removed_pieces: 0 };
  const groups = new PieceGroups(layout);
  const list_loose = () => layout.pieces.flatMap((piece, id) => (piece && groups.group_of(id) !== groups.main ? [id] : []));
  let loose = list_loose();
  // The grid includes headroom for repairs. Favor a support inside the
  // original height before growing the roof by a plate or a whole brick.
  const top = layout.pieces.reduce((z, p) => p ? Math.max(z, p.z + p.size_z) : z, 0);
  const rounds = max_rounds + 60 * groups.count;
  let failures = 0;
  for (let round = 0; round < rounds && groups.count > 1 && failures < most_failures; round++) {
    let contacts = find_contacts(layout, groups, loose, random);
    if (contacts.length === 0) contacts = find_contacts(layout, groups, (loose = list_loose()), random);
    if (contacts.length === 0) break;
    const contact = contacts[Math.floor(random() * contacts.length)];
    const pressure = failures / Math.max(12, Math.min(groups.count, 12) * 4);
    if (pressure > 3) {
      if (failures % 12 === 0 && extend_plate(layout, contacts, groups, random, loose)) {
        result.added_supports++;
        failures = 0;
        continue;
      }
      // Try a few other local layouts before allowing a taller support.
      const support = add_support(layout, contacts, groups, pressure > 4 ? layout.nz : top);
      if (support !== undefined) {
        result.added_supports++;
        groups.compare([], [], [support])!.commit();
        failures = 0;
        continue;
      }
    }
    const change = rebuild_area(layout, contact, groups, random, {
      radius: 2 + Math.floor(random() * 3),
      plates_only: pressure > 1 && random() < 0.6,
      ignore_colour: pressure > 2 && random() < 0.5,
      release_special: pressure > 0.5,
      accept: (group_change, piece_change) => group_change < 0 || (group_change === 0 && piece_change <= 0),
      on_added: (id) => loose.push(id),
    });
    for (const id of groups.take_split()) loose.push(id);
    if (change !== undefined && change < 0) failures = 0;
    else failures++;
  }
  if (groups.count > 1) {
    // Only small loose groups can go. A large loose group stays, and the report says so.
    const total = groups.piece_count;
    const largest_loose = Math.max(3, Math.min(400, total * 0.08), Math.min(8, total * 0.3));
    const keep = new Set<number>();
    // A mounting brick must keep its support. A marked feature must remain
    // visible even if the only possible bridge would fill a protected opening.
    const retain = (id: number) => {
      const group = groups.group_of(id);
      if (group !== undefined) keep.add(group);
    };
    for (const id of layout.locked) retain(id);
    layout.grid.features?.forEach((level, cell) => {
      if (level === 2 && layout.owner[cell] >= 0) retain(layout.owner[cell]);
    });
    const doomed = layout.pieces.flatMap((piece, id) => {
      const group = groups.group_of(id);
      return piece && group !== undefined && group !== groups.main && groups.size_of(group) <= largest_loose && !keep.has(group) ? [id] : [];
    });
    result.removed_pieces = doomed.length;
    for (const id of doomed) {
      groups.forget(id);
      clear_cells(layout, layout.remove(id));
    }
  }
  result.joined = groups.count === 1;
  return result;
}

function clear_cells(layout: Layout, piece: Piece): void {
  for (let z = piece.z; z < piece.z + piece.size_z; z++)
    for (let y = piece.y; y < piece.y + piece.size_y; y++)
      for (let x = piece.x; x < piece.x + piece.size_x; x++) {
        if (layout.owner_at(x,y,z) < 0) layout.cells[layout.index_of(x, y, z)] = empty_cell;
      }
}

const contact_limit = 40;

/** Tie a detail into an existing wall by extending a plate beneath or above it.
 * Only extend into a cell crossed by the source. Roll back if the split
 * disconnects another part of the wall or doesn't join the detail. */
function extend_plate(layout: Layout, contacts: Contact[], groups: PieceGroups, random: Random, loose: number[]): boolean {
  if (layout.options.style === "bricks") return false;
  const part = find_part("plate", 2, 1);
  for (const [x, y, z] of contacts) {
    const id = layout.owner_at(x, y, z);
    const detail = layout.pieces[id]!;
    const below = detail.z - 1;
    for (const base of [below, detail.z + detail.size_z]) {
      if (base === below ? !has_tube(detail, x, y) : !has_stud(detail, x, y)) continue;
      const cell = layout.index_of(x, y, base);
      if (cell < 0 || !layout.grid.coverage[cell] || layout.is_reserved(x, y, base) || layout.cells[cell] !== empty_cell || layout.owner[cell] >= 0) continue;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const anchor = layout.owner_at(x + dx, y + dy, base);
        if (anchor < 0 || groups.group_of(anchor) === groups.group_of(id) || layout.locked.has(anchor)) continue;
        const piece = layout.pieces[anchor]!;
        if (!["brick", "plate"].includes(parts[piece.part].kind) || !is_available(part, piece.colour)) continue;
        const touched = new Set<number>();
        layout.for_each_joined(anchor, (other) => touched.add(other));
        layout.remove(anchor);
        layout.cells[cell] = piece.colour;
        const bridge = layout.add({
          part, colour: piece.colour, x: x + Math.min(0, dx), y: y + Math.min(0, dy), z: base,
          size_x: 1 + Math.abs(dx), size_y: 1 + Math.abs(dy), size_z: 1, mounted_on: -1, facing: 0, group: 0,
        });
        const added = [bridge, ...layout.fill(
          [piece.x, piece.y, piece.z],
          [piece.x + piece.size_x - 1, piece.y + piece.size_y - 1, piece.z + piece.size_z - 1],
          random, { noise: 0, plates_only: true },
        )];
        const comparison = groups.compare([anchor], touched, added);
        if (comparison && comparison.change < 0) {
          comparison.commit();
          loose.push(...added, ...groups.take_split());
          return true;
        }
        for (const added_id of added) layout.remove(added_id);
        layout.cells[cell] = empty_cell;
        layout.put_back(anchor, piece);
      }
    }
  }
  return false;
}

/** Cells of loose pieces that touch a piece from another group. Drops some entries from `loose` that are no longer loose. */
function find_contacts(layout: Layout, groups: PieceGroups, loose: number[], random: Random): Contact[] {
  // Clean a part of the list each time.
  for (let count = 0; count < 200 && loose.length > 0; count++) {
    const at = Math.floor(random() * loose.length);
    if (layout.pieces[loose[at]] && groups.group_of(loose[at]) !== groups.main) continue;
    loose[at] = loose[loose.length - 1];
    loose.pop();
  }
  const contacts: Contact[] = [];
  const start = Math.floor(random() * loose.length);
  for (let count = 0; count < loose.length && contacts.length < contact_limit; count++) {
    const at = (start + count) % loose.length;
    const id = loose[at];
    const piece = layout.pieces[id];
    const group = groups.group_of(id);
    if (!piece || group === groups.main) continue;
    for (let z = piece.z; z < piece.z + piece.size_z; z++)
      for (let y = piece.y; y < piece.y + piece.size_y; y++)
        for (let x = piece.x; x < piece.x + piece.size_x; x++)
          for (const [step_x, step_y, step_z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
            const other = layout.owner_at(x + step_x, y + step_y, z + step_z);
            if (other >= 0 && other !== id && groups.group_of(other) !== group) {
              contacts.push([x, y, z]);
              break;
            }
          }
  }
  return contacts;
}

interface RebuildRules {
  radius: number;
  plates_only: boolean;
  ignore_colour: boolean;
  /** Also rebuild slopes and side tiles. */
  release_special: boolean;
  /** Changes in the number of groups and pieces. */
  accept: (group_change: number, piece_change: number) => boolean;
  on_added?: (id: number) => void;
}

/** Remove the pieces near a cell and fill the gap again. Returns the change in groups, or undefined when the old layout was better. */
function rebuild_area(layout: Layout, [x, y, z]: Contact, groups: PieceGroups, random: Random, rules: RebuildRules): number | undefined {
  const { radius } = rules;
  const targets = new Set<number>();
  const band_start = z - ((((z - layout.options.band_origin) % 3) + 3) % 3);
  const from_z = band_start - (random() < 0.4 ? 3 : 0);
  const to_z = band_start + 2 + (random() < 0.4 ? 3 : 0);
  for (let cell_z = Math.max(0, from_z); cell_z <= Math.min(layout.nz - 1, to_z); cell_z++)
    for (let cell_y = Math.max(0, y - radius); cell_y <= Math.min(layout.ny - 1, y + radius); cell_y++)
      for (let cell_x = Math.max(0, x - radius); cell_x <= Math.min(layout.nx - 1, x + radius); cell_x++) {
        const id = layout.owner_at(cell_x, cell_y, cell_z);
        if (id < 0 || layout.locked.has(id)) continue;
        const { kind } = parts[layout.pieces[id]!.part];
        const is_special = kind !== "brick" && kind !== "plate" && kind !== "tile";
        const is_side_tile = layout.pieces[id]!.mounted_on >= 0;
        if (is_side_tile || (is_special && !(rules.release_special && Math.abs(cell_x - x) + Math.abs(cell_y - y) <= 2))) continue;
        targets.add(id);
      }
  // A side tile leaves together with the brick that holds it.
  for (const id of [...targets]) for (const tile of layout.mounts.get(id) ?? []) targets.add(tile);
  if (targets.size === 0) return undefined;

  const touched = new Set<number>();
  for (const id of targets) {
    layout.for_each_joined(id, (other) => {
      if (!targets.has(other)) touched.add(other);
    });
  }
  // Removed ids get new pieces. Their old groups must not count, so the fill sees them as new.
  const group_of = (id: number) => (targets.has(id) ? undefined : groups.group_of(id));
  const removed = [...targets].map((id) => [id, layout.remove(id)] as const);
  const normal = removed.filter(([, piece]) => piece.mounted_on < 0).map(([, piece]) => piece);
  const low: Contact = [
    Math.min(...normal.map((piece) => piece.x)), Math.min(...normal.map((piece) => piece.y)), Math.min(...normal.map((piece) => piece.z)),
  ];
  const high: Contact = [
    Math.max(...normal.map((piece) => piece.x + piece.size_x)) - 1,
    Math.max(...normal.map((piece) => piece.y + piece.size_y)) - 1,
    Math.max(...normal.map((piece) => piece.z + piece.size_z)) - 1,
  ];
  const added = layout.fill(low, high, random, {
    noise: 4, group_of, plates_only: rules.plates_only, ignore_colour: rules.ignore_colour,
  });
  const comparison = groups.compare([...targets], touched, added);
  if (comparison && rules.accept(comparison.change, added.length - removed.length)) {
    comparison.commit();
    if (rules.on_added) added.forEach(rules.on_added);
    return comparison.change;
  }
  for (const id of added) layout.remove(id);
  for (const [id, piece] of removed) layout.put_back(id, piece);
  return undefined;
}

/** Lay one extra piece over or under two neighbours to join them. Returns the id of the new piece. */
function add_support(layout: Layout, contacts: Contact[], groups: PieceGroups, top: number): number | undefined {
  return try_support(layout, contacts, groups, true, top)
    ?? try_support(layout, contacts, groups, false, top);
}

/** The most common colour around a new piece, so that it does not stand out. */
function surrounding_colour(layout: Layout, [x, y, z]: Contact, height: number): number | undefined {
  const counts = new Map<number, number>();
  for (let level = z - 1; level <= z + height; level++)
    for (let row = y - 2; row <= y + 2; row++)
      for (let column = x - 2; column <= x + 2; column++) {
        if (!layout.is_filled(column, row, level) || !layout.is_in_view(column, row, level)) continue;
        const { colour } = layout.pieces[layout.owner_at(column, row, level)] ?? {};
        if (colour !== undefined) counts.set(colour, (counts.get(colour) ?? 0) + 1);
      }
  return [...counts].sort((first, second) => second[1] - first[1])[0]?.[0];
}

function try_support(layout: Layout, contacts: Contact[], groups: PieceGroups, only_hidden: boolean, ceiling: number): number | undefined {
  const is_brick_style = layout.options.style === "bricks";
  const height = is_brick_style ? 3 : 1;
  const part = find_part(is_brick_style ? "brick" : "plate", 2, 1);
  for (const [x, y, z] of contacts) {
    const id = layout.owner_at(x, y, z);
    const piece = layout.pieces[id]!;
    for (const [step_x, step_y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const [other_x, other_y] = [x + step_x, y + step_y];
      const other_id = layout.owner_at(other_x, other_y, z);
      if (other_id < 0 || groups.group_of(other_id) === groups.group_of(id)) continue;
      const other = layout.pieces[other_id]!;
      const top = piece.z + piece.size_z;
      const over = top === other.z + other.size_z && has_stud(piece, x, y) && has_stud(other, other_x, other_y);
      const under = piece.z === other.z && piece.z >= height && has_tube(piece, x, y) && has_tube(other, other_x, other_y);
      for (const base of [under ? piece.z - height : -1, over ? top : -1]) {
        if (base < 0 || base + height > ceiling) continue;
        let is_free = true;
        for (let plate = base; plate < base + height; plate++) {
          for (const [cell_x, cell_y] of [[x, y], [other_x, other_y]]) {
            if (layout.is_filled(cell_x, cell_y, plate) || layout.is_reserved(cell_x, cell_y, plate) || layout.owner_at(cell_x, cell_y, plate) >= 0) is_free = false;
          }
        }
        if (!is_free) continue;
        const is_seen = layout.is_in_view(x, y, base) || layout.is_in_view(other_x, other_y, base);
        if (only_hidden && is_seen) continue;
        const wanted = surrounding_colour(layout, [x, y, base], height) ?? piece.colour;
        const colour = [wanted, piece.colour].find((choice) => is_available(part, choice)) ?? layout.options.filler_colour;
        for (let plate = base; plate < base + height; plate++) {
          layout.cells[layout.index_of(x, y, plate)] = colour;
          layout.cells[layout.index_of(other_x, other_y, plate)] = colour;
        }
        return layout.add({
          part, colour, x: Math.min(x, other_x), y: Math.min(y, other_y), z: base,
          size_x: 1 + Math.abs(step_x), size_y: 1 + Math.abs(step_y), size_z: height, facing: 0, mounted_on: -1, group: 0,
        });
      }
    }
  }
  return undefined;
}

/** Rebuild random areas and keep each change that saves pieces without a loose group. */
export function reduce_pieces(layout: Layout, random: Random, rounds: number, on_round?: (fraction: number) => void): void {
  const groups = new PieceGroups(layout);
  for (let round = 0; round < rounds; round++) {
    if (round % 20 === 0) on_round?.(round / rounds);
    const ids = layout.pieces.length;
    const piece = layout.pieces[Math.floor(random() * ids)];
    if (!piece) continue;
    rebuild_area(layout, [piece.x, piece.y, piece.z], groups, random, {
      radius: 2 + Math.floor(random() * 3), plates_only: false, ignore_colour: false, release_special: false,
      accept: (group_change, piece_change) => group_change <= 0 && piece_change <= 0,
    });
  }
}

/** Try a different bond around overloaded connections without changing the
 * occupied cells or their colors. Mounted parts and rigs need their own IDs. */
export function reinforce_weak_joints(layout: Layout, random: Random): void {
  const { nx, ny, nz, pieces } = layout;
  if (!pieces.length || layout.mounts.size) return;
  // A load check visits the whole model. Bound the total work on large builds.
  const rounds = Math.min(48, Math.floor(150_000 / pieces.length));
  if (!rounds) return;
  const measure = () => {
    const model = { nx, ny, nz, pieces: pieces.filter((piece): piece is Piece => piece !== null), joints: [] };
    const report = analyse_stability(model, build_joints(model));
    return { pieces: model.pieces, report };
  };
  let current = measure();
  if (!current.report.connected || !current.report.weak_joints.length) return;
  const groups = new PieceGroups(layout);
  for (let round = 0; round < rounds && current.report.weak_joints.length; round++) {
    const weak = current.report.weak_joints;
    const [a, b] = weak[round % weak.length].map((id) => current.pieces[id]);
    const overlap: Contact = [Math.max(a.x, b.x), Math.max(a.y, b.y), Math.max(a.z, b.z) - (random() < 0.5 ? 1 : 0)];
    rebuild_area(layout, overlap, groups, random, {
      radius: 1 + Math.floor(random() * 3), plates_only: false, ignore_colour: false, release_special: false,
      accept(change, extra) {
        if (change !== 0 || extra > 6) return false;
        const candidate = measure();
        if (!candidate.report.connected || candidate.report.weak_joints.length >= weak.length || candidate.report.score < current.report.score) return false;
        current = candidate;
        return true;
      },
    });
  }
}
