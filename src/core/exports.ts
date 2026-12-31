import { colours, element_id_of, estimate_unit_cost, parts } from "./catalog";
import { equipment, needs_spacer, wheel_dimensions } from "./wheel_parts";
import type { Assembly, BomLine, BrickModel, Piece } from "./types";

export function make_bom(pieces: Piece[]): BomLine[] {
  const lines = new Map<string, BomLine>();
  for (const { part, colour } of pieces) {
    const key = `${part}/${colour}`;
    const line = lines.get(key);
    if (line) line.quantity++;
    else lines.set(key, { part, colour, quantity: 1, unit_cost: estimate_unit_cost(part, colour) });
  }
  return [...lines.values()].sort((first, second) => first.colour - second.colour || first.part - second.part);
}

export function bom_cost(bom: BomLine[]): number {
  return bom.reduce((sum, line) => sum + line.quantity * line.unit_cost, 0);
}

/** BrickLink "Upload BrickLink XML format" for a wanted list. */
export function bricklink_xml(bom: BomLine[]): string {
  const items = bom.map(
    ({ part, colour, quantity }) =>
      `<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>${parts[part].bricklink}</ITEMID><COLOR>${colours[colour].bricklink}</COLOR><MINQTY>${quantity}</MINQTY></ITEM>`,
  );
  return `<INVENTORY>\n${items.join("\n")}\n</INVENTORY>\n`;
}

/** Rebrickable part list import. */
export function rebrickable_csv(bom: BomLine[]): string {
  return ["Part,Color,Quantity", ...bom.map(({ part, colour, quantity }) => `${parts[part].rebrickable},${colours[colour].rebrickable},${quantity}`)].join("\n") + "\n";
}

/** Pick a Brick upload. Lines without an element ID are left out and returned separately. */
export function pick_a_brick_csv(bom: BomLine[]): { csv: string; missing: BomLine[] } {
  const known = bom.filter(({ part, colour }) => element_id_of(part, colour) > 0);
  return {
    csv: ["elementId,quantity", ...known.map(({ part, colour, quantity }) => `${element_id_of(part, colour)},${quantity}`)].join("\n") + "\n",
    missing: bom.filter(({ part, colour }) => element_id_of(part, colour) === 0),
  };
}

export function full_csv(bom: BomLine[]): string {
  const quote = (text: string) => `"${text.replaceAll('"', '""')}"`;
  const rows = bom.map(({ part, colour, quantity, unit_cost }) =>
    [
      parts[part].bricklink, quote(parts[part].name), quote(colours[colour].name), quantity, element_id_of(part, colour) || "",
      colours[colour].bricklink, unit_cost.toFixed(3), (unit_cost * quantity).toFixed(2),
    ].join(","),
  );
  return ["Part ID,Part name,Color,Quantity,LEGO element ID,BrickLink color ID,Estimated unit cost USD,Estimated cost USD", ...rows].join("\n") + "\n";
}

type Matrix = [number, number, number, number, number, number, number, number, number];

const along_x: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const along_y: Matrix = [0, 0, 1, 0, 1, 0, -1, 0, 0];
/** A vertical axle. LDraw draws axles along X. */
const axle_upright: Matrix = [0, -1, 0, 1, 0, 0, 0, 0, 1];
/** A vertical bush with its notched end down, so that it fits between four studs. */
const bush_upright: Matrix = [1, 0, 0, 0, 0, 1, 0, -1, 0];
const pin_height = 14;

/**
 * Position of a piece in LDraw units: 20 per stud, 8 per plate, Y points down.
 * Model x maps to LDraw X and model y maps to LDraw Z.
 */
export function ldraw_placement(piece: Piece): { origin: [number, number, number]; matrix: Matrix } {
  const centre_x = 20 * (piece.x + piece.size_x / 2);
  const centre_z = 20 * (piece.y + piece.size_y / 2);
  const top = -8 * (piece.z + piece.size_z);
  const [facing_x, facing_z] = [[1, 0], [0, 1], [-1, 0], [0, -1]][piece.facing];
  const { kind } = parts[piece.part];
  const rotation = facing_matrix(facing_x, facing_z);
  if (equipment(piece.part)) {
    const { offset, set } = wheel_dimensions(piece.part, piece.wheel_set);
    // The bead of 18976, and both parts in the 86652/32019 pair, are off centre in LDraw.
    const datum = kind === "wheel" && needs_spacer(set) ? 6 : (kind === "wheel" || kind === "tyre") && set.diameter === 62.4 ? 9.5 : 0;
    const shift = Math.round(offset * 5) / 2 - datum;
    const origin: [number,number,number] = [centre_x + shift*facing_x, -8*piece.z - pin_height, centre_z + shift*facing_z];
    // The shaft stop is on local +X, inboard. Rims and tires point out along local -Z.
    const matrix: Matrix = kind === "wheel_axle" ? [-facing_x,0,facing_z,0,1,0,-facing_z,0,-facing_x] : rotation;
    return { origin, matrix };
  }
  if (kind === "pin") return { origin: [centre_x, -8 * piece.z - pin_height, centre_z], matrix: piece.facing === 0 ? along_x : along_y };
  if (kind === "axle") return { origin: [centre_x, -8 * (piece.z + piece.size_z / 2), centre_z], matrix: axle_upright };
  // A bush on top of a plate stands on it. A bush below a guide plate touches it.
  if (kind === "bush") return { origin: [centre_x, piece.facing === 0 ? top + 10 : -8 * piece.z - 10, centre_z], matrix: bush_upright };
  if (kind === "turntable_top") return { origin: [centre_x, top, centre_z], matrix: along_x };
  if (piece.mounted_on >= 0) {
    // The tile stands on edge. Local -Y (its smooth face) points outward. The tile covers the full five plates.
    const wall = [centre_x - 10 * facing_x, centre_z - 10 * facing_z];
    const outward: [number, number] = [wall[0] + 8 * facing_x, wall[1] + 8 * facing_z];
    const matrix: Matrix = facing_x !== 0 ? [0, -facing_x, 0, 1, 0, 0, 0, 0, facing_x] : [1, 0, 0, 0, 0, facing_z, 0, -facing_z, 0];
    return { origin: [outward[0], top + 20, outward[1]], matrix };
  }
  switch (kind) {
    case "slope":
    case "inverted_slope":
      return { origin: [centre_x - 10 * facing_x, top, centre_z - 10 * facing_z], matrix: rotation };
    case "cheese_slope":
    case "bow":
      return { origin: [centre_x, -8 * piece.z, centre_z], matrix: rotation };
    case "windscreen":
      return { origin: [centre_x - 10 * facing_x, top, centre_z - 10 * facing_z], matrix: rotation };
    case "panel":
      return { origin: [centre_x, top, centre_z], matrix: facing_matrix(-facing_x,-facing_z) };
    case "window":
      return { origin: [centre_x, top, centre_z], matrix: rotation };
    case "wedge":
    case "corner": {
      const [c,s] = [[1,0],[0,1],[-1,0],[0,-1]][(piece.facing + Number(kind === "wedge")) % 4];
      // 2420's datum is its elbow stud, 26601's datum is the footprint centre.
      const shift = kind === "corner" ? 10 : 0;
      return { origin:[centre_x-shift*(c-s),top,centre_z-shift*(s+c)], matrix:[c,0,-s,0,1,0,s,0,c] };
    }
    case "side_stud_brick":
      return { origin: [centre_x, top, centre_z], matrix: rotation };
    default:
      return { origin: [centre_x, top, centre_z], matrix: piece.size_x >= piece.size_y ? along_x : along_y };
  }
}

/** Rotation about the vertical axis that points local -Z (the low side of a slope) at the facing direction. */
function facing_matrix(facing_x: number, facing_z: number): Matrix {
  // Columns: local X, local Y, local Z. Local Z is the opposite of the facing direction.
  const z_axis = [-facing_x, -facing_z];
  const x_axis = [z_axis[1], -z_axis[0]];
  return [x_axis[0], 0, z_axis[0], 0, 1, 0, x_axis[1], 0, z_axis[1]];
}

/** LDraw model with one STEP per building step. BrickLink Studio and LeoCAD open it. */
export function ldraw_file(model: BrickModel, root: Assembly, title: string): string {
  const line = (id: number) => {
    const piece = model.pieces[id];
    const { origin, matrix } = ldraw_placement(piece);
    return `1 ${colours[piece.colour].ldraw} ${origin.join(" ")} ${matrix.join(" ")} ${parts[piece.part].ldraw}.dat`;
  };
  const files: string[] = [];
  const write = (assembly: Assembly, name: string) => {
    const lines = [`0 FILE ${name}`, `0 ${name === "main.ldr" ? title : name}`, `0 Name: ${name}`];
    const children: [Assembly, string][] = [];
    for (const step of assembly.steps) {
      for (const child of step.sub_assemblies) {
        const child_name = `sub-assembly-${child.id}.ldr`;
        children.push([child, child_name]);
        lines.push(`1 16 0 0 0 1 0 0 0 1 0 0 0 1 ${child_name}`);
      }
      lines.push(...step.pieces.map(line), "0 STEP");
    }
    files.push(lines.join("\r\n"));
    for (const [child, child_name] of children) write(child, child_name);
  };
  write(root, "main.ldr");
  return files.join("\r\n") + "\r\n";
}
