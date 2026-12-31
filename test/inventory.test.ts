import { expect, it } from "vitest";
import { colours, estimate_unit_cost, find_part, is_available, parts } from "../src/core/catalog";
import { bricklink_xml, full_csv, rebrickable_csv, pick_a_brick_csv } from "../src/core/exports";
import { parse_inventory, purchase_list } from "../src/core/inventory";
import { use_stock } from "../src/core/stock_layout";
import { generate, default_parameters } from "../src/core/generate";
import { sample_duck } from "../src/core/samples";
import { check_build } from "./check_build";
import type { Piece } from "../src/core/types";

const red = colours.findIndex(c => c.name === "Red");
const brick = find_part("brick", 4, 2);
const row = { part: brick, colour: red, quantity: 7, unit_cost: estimate_unit_cost(brick, red) };

it("uses the correct color system for every exported inventory format", () => {
  for (const text of [full_csv([row]), bricklink_xml([row]), rebrickable_csv([row]), pick_a_brick_csv([row]).csv]) {
    const { inventory, ignored } = parse_inventory(text);
    expect(ignored).toBe(0);
    expect(inventory).toEqual([[brick, red, 7]]);
  }
});

it("aggregates duplicate rows, counts skipped items and never spends a part twice", () => {
  const text = "\ufeffpart_num;color_id;quantity;Unused\r\n" +
    parts[brick].rebrickable + ";" + colours[red].rebrickable + ";3;\"a;b\"\r\n" +
    parts[brick].rebrickable + ";" + colours[red].rebrickable + ";6;\r\n" +
    "invalid;0;1;\r\n3001;0;-1;\r\n3001;0;0.5;\r\n";
  const { inventory, ignored } = parse_inventory(text);
  expect(ignored).toBe(3);
  expect(inventory).toEqual([[brick, red, 9]]);
  const { rows, owned, needed, cost, missing } = purchase_list([row, row], inventory);
  expect([rows[0].use, rows[1].use]).toEqual([7, 2]);
  expect([owned, needed]).toEqual([9, 5]);
  expect(cost).toBeCloseTo(row.unit_cost * 5);
  expect(missing).toEqual([{ ...row, quantity: 5 }]);
  expect(() => parse_inventory("Part,Color,Quantity\n3001,0,0")).toThrow();
  expect(() => parse_inventory("<INVENTORY><ITEM><ITEMTYPE>S</ITEMTYPE><ITEMID>3001</ITEMID><COLOR>11</COLOR><QTY>3</QTY></ITEM></INVENTORY>")).toThrow();
});

function volume(pieces: Piece[]): string[] {
  const all: string[] = [];
  for (const p of pieces) for (let x = p.x; x < p.x + p.size_x; x++)
    for (let y = p.y; y < p.y + p.size_y; y++) for (let z = p.z; z < p.z + p.size_z; z++)
      all.push([x, y, z, p.colour].join());
  return all.sort();
}

it("uses spare plates for missing bricks without changing occupied cells or the color of any stud", () => {
  const before = generate({ type: "scene", scene: sample_duck() }, { ...default_parameters, target_pieces: 110 });
  const inventory: [number,number,number][] = [];
  for (const row of before.bom) {
    if (parts[row.part].kind !== "brick") continue;
    const { length, width } = parts[row.part];
    const plate = find_part("plate", length, width);
    if (plate >= 0 && is_available(plate, row.colour)) inventory.push([plate, row.colour, 1000]);
  }
  const after = use_stock(before, { ...default_parameters, inventory });
  expect(purchase_list(after.bom, inventory).cost).toBeLessThan(purchase_list(before.bom, inventory).cost);
  expect(volume(after.model.pieces)).toEqual(volume(before.model.pieces));
  expect(after.stability.score).toBeGreaterThanOrEqual(before.stability.score);
  expect(check_build(after)).toEqual([]);
  expect(use_stock(before, { ...default_parameters, inventory, use_inventory: false })).toBe(before);
  expect(use_stock(before, { ...default_parameters, inventory: before.bom.map(i => [i.part, i.colour, i.quantity]) })).toBe(before);
});
