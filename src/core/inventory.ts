import { colours, element_id_of, is_available, parts } from "./catalog";
import { bom_cost } from "./exports";
import type { BomLine, DesignParameters } from "./types";

export type Inventory = DesignParameters["inventory"];
export const stock_key = (part: number, colour: number) => part * colours.length + colour;

export function inventory_map(inventory: Inventory): Map<number, number> {
  const amounts = new Map<number, number>();
  for (const [part, colour, quantity] of inventory) {
    const key = stock_key(part, colour);
    amounts.set(key, (amounts.get(key) ?? 0) + quantity);
  }
  return amounts;
}

/** Quantities are consumed once, even if a caller passes separate BOM lines for one element. */
export function purchase_list(bom: BomLine[], inventory: Inventory) {
  const left = inventory_map(inventory);
  let owned = 0, needed = 0;
  const missing: BomLine[] = [];
  const rows = bom.map(item => {
    const key = stock_key(item.part, item.colour);
    const n = left.get(key) ?? 0;
    const use = Math.min(n, item.quantity);
    const buy = item.quantity - use;
    left.set(key, n - use);
    owned += use;
    needed += buy;
    if (buy) missing.push({ ...item, quantity: buy });
    return { ...item, use, buy };
  });
  return { rows, missing, owned, needed, cost: bom_cost(missing) };
}

function csv_fields(line: string, separator: string): string[] {
  const values = [];
  let field = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') {
      if (quoted && line[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && line[i] === separator) {
      values.push(field.trim());
      field = "";
    } else field += line[i];
  }
  if (quoted) return [];
  values.push(field.trim());
  return values;
}

const elements = new Map<string, [number, number]>();
for (let p = 0; p < parts.length; p++) for (let c = 0; c < colours.length; c++) {
  const id = element_id_of(p, c);
  if (id && is_available(p, c)) elements.set(String(id), [p, c]);
}

/** Accept the four files exported by this app and standard Rebrickable inventory column names.
 * BrickLink and Rebrickable use different numeric codes for the same colours. */
export function parse_inventory(input: string): { inventory: Inventory; ignored: number; format: string } {
  if (input.length > 8 * 1024 * 1024) throw new Error("Choose a parts list under 8 MB.");
  const text = input.trim();
  const counts = new Map<number, number>();
  let ignored = 0;
  let format = "Rebrickable CSV";
  function add(p: number, c: number, q: string) {
    const key = stock_key(p, c);
    const amount = (counts.get(key) ?? 0) + Number(q);
    if (p < 0 || c < 0 || !is_available(p, c) || !/^\d+$/.test(q) || !Number(q) || amount > 1_000_000) {
      ignored++;
      return;
    }
    counts.set(key, amount);
  }
  function item(id: string, colour: string, q: string, bl: boolean) {
    const source = bl ? "bricklink" : "rebrickable";
    const part = parts.findIndex(p => p[source].toLowerCase() === id?.toLowerCase());
    const c = colours.findIndex(entry => String(entry[source]) === colour || entry.name.toLowerCase() === colour?.toLowerCase());
    add(part, c, q);
  }
  if (text.startsWith("<")) {
    format = "BrickLink XML";
    // Extract text fields only. Do not interpret entities, markup or external references.
    for (const [row] of text.matchAll(/<ITEM\s*>[^]*?<\/ITEM\s*>/gi)) {
      const field = (tag: string) => row.match(new RegExp("<" + tag + ">([^<]*)</" + tag + ">", "i"))?.[1].trim() ?? "";
      if (field("ITEMTYPE") && field("ITEMTYPE") !== "P") { ignored++; continue; }
      item(field("ITEMID"), field("COLOR"), field("QTY") || field("MINQTY") || field("QUANTITY"), true);
    }
  } else {
    const [first, ...lines] = text.split(/\r?\n/);
    const separator = first.includes("\t") ? "\t" : first.includes(";") ? ";" : ",";
    const titles = csv_fields(first, separator).map(s => s.toLowerCase().replace(/[^a-z0-9]/g, ""));
    const column = (...names: string[]) => titles.findIndex(s => names.includes(s));
    const id = column("part", "partnum", "partid", "partnumber", "itemid", "bricklinkpartid");
    const bl = column("bricklinkcolorid", "bricklinkcolourid", "blcolorid") >= 0 || titles.includes("itemid");
    const c = bl ? column("bricklinkcolorid", "bricklinkcolourid", "blcolorid") : column("color", "colour", "colorid", "colourid");
    const color = c >= 0 ? c : column("color", "colour", "colorid", "colourid");
    const el = column("elementid", "legoelementid");
    const q = column("quantity", "qty", "minqty", "amount");
    if (q < 0 || ((id < 0 || color < 0) && el < 0)) throw new Error("The CSV needs Part, Color, Quantity or elementId, quantity columns.");
    if (bl) format = "BrickLink CSV";
    else if (id < 0) format = "Pick a Brick CSV";
    for (const line of lines) {
      if (!line.trim()) continue;
      const fields = csv_fields(line, separator);
      if (id >= 0 && color >= 0) item(fields[id], fields[color], fields[q], bl);
      else {
        const [p, c] = elements.get(fields[el]) ?? [-1, -1];
        add(p, c, fields[q]);
      }
    }
  }
  if (!counts.size) throw new Error("No supported parts and colors found. Your previous inventory is unchanged.");
  const inventory: Inventory = Array.from(counts, ([key, n]) => [Math.floor(key / colours.length), key % colours.length, n]);
  return { inventory, ignored, format };
}
