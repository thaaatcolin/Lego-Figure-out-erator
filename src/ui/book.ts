import { colours, parts } from "../core/catalog";
import type { Assembly, GenerationResult, JointKind, ModelJoint } from "../core/types";
import { is_rotation } from "../core/kinematics";
import type { PictureMaker } from "./viewer";

/** A finished sub-assembly that joins the model. */
export interface Attachment {
  name: string;
  from_side: boolean;
  /** Set when the sub-assembly moves on a joint. */
  joint?: ModelJoint;
}

const joint_actions: Record<JointKind, string> = {
  turntable: "press it onto the turntable",
  hinge: "push its hole onto the black pin",
  slide: "set it in the smooth slot",
  lift: "slide its two plates with holes down the axle",
};

/** Text that tells the builder how to attach the sub-assemblies of a page. */
export function attach_text({ attached }: BookPage): string {
  return attached
    .map(({ name, from_side, joint }) => (joint ? `${name} (${joint.name}): ${joint_actions[joint.kind]}` : `${name}${from_side ? " (from the side)" : ""}`))
    .join("; ");
}

/** One picture in the instructions. */
export interface BookPage {
  /** "12" for the main model, "A3" for step 3 of sub-assembly A. */
  label: string;
  /** Empty for the main model. */
  assembly_name: string;
  /** Every piece of the assembly in building order. A page shows the first `shown_count` of them. */
  sequence: number[];
  shown_count: number;
  added: number[];
  view: number;
  /** Turn of the camera since the last page of the same assembly. */
  is_turned: boolean;
  parts: { part: number; colour: number; quantity: number }[];
  /** Finished sub-assemblies that the builder attaches in this step. */
  attached: Attachment[];
  instruction?: string;
}

/** Pieces on a page, the new ones included. */
export function shown_pieces({ sequence, shown_count }: BookPage): number[] {
  return sequence.slice(0, shown_count);
}

/** The order in which the pieces join the whole build, and how many are in place after each page. */
export interface BuildOrder {
  pieces: number[];
  counts: number[];
}

export function make_build_order(pages: BookPage[]): BuildOrder {
  const placed = new Set<number>();
  const counts = pages.map(({ added }) => {
    for (const id of added) placed.add(id);
    return placed.size;
  });
  return { pieces: [...placed], counts };
}

export function travel_text({ kind, low, high }: ModelJoint): string {
  if (low === high) return "does not move";
  const unit = is_rotation(kind) ? "°" : " mm";
  if (is_rotation(kind) && high - low >= 360) return "turns all the way round";
  return `${Math.round(low)} to ${Math.round(high)}${unit}`;
}

/** List the steps in building order. The steps of a sub-assembly come before the step that uses it. */
export function make_pages({ model, root }: GenerationResult): BookPage[] {
  const pages: BookPage[] = [];
  let next_name = 0;
  // The piece that joins the parent shows which sub-assembly is the moving group.
  const group_sizes = new Map<number, number>();
  for (const { group, mounted_on } of model.pieces) if (mounted_on < 0) group_sizes.set(group, (group_sizes.get(group) ?? 0) + 1);
  const is_whole_group = ({ all_pieces }: Assembly, group: number) => all_pieces.filter((id) => model.pieces[id].group === group && model.pieces[id].mounted_on < 0).length === group_sizes.get(group);
  const walk = (assembly: Assembly, name: string) => {
    const shown: number[] = [];
    let last_view = 0;
    assembly.steps.forEach((step, index) => {
      const attached = step.sub_assemblies.map((child) => {
        const child_name = assembly === root && model.pieces[child.all_pieces[0]].section === "lid" ? "Lid" : letters(next_name++);
        walk(child, child_name);
        const group = model.pieces[child.steps[0].pieces[0] ?? child.all_pieces[0]].group;
        const joint = model.joints.length > 0 && is_whole_group(child, group) ? model.joints.find((item) => item.child === group) : undefined;
        return { name: child_name, from_side: child.attach_from_side, joint };
      });
      const added = [...step.pieces, ...step.sub_assemblies.flatMap((child) => child.all_pieces)];
      for (const id of added) shown.push(id);
      const counts = new Map<string, BookPage["parts"][number]>();
      for (const id of step.pieces) {
        const { part, colour } = model.pieces[id];
        const key = `${part}/${colour}`;
        const line = counts.get(key);
        if (line) line.quantity++;
        else counts.set(key, { part, colour, quantity: 1 });
      }
      let instruction: string | undefined;
      const kinds = step.pieces.map(id => parts[model.pieces[id].part].kind);
      if (attached.some(child => child.name === "Lid")) instruction = "Press the lid onto the four rim studs. Lift straight up to remove it.";
      else if (kinds.includes("wheel_axle")) instruction = kinds.includes("wheel_bush")
        ? "Fit the half bush against the axle stop. Insert the axle from inside."
        : "Insert the axle from inside. Keep the stop against the inner face.";
      else if (kinds.includes("tyre")) instruction = "Seat the tire evenly around the rim.";
      else if (step.sub_assemblies.some(child => child.all_pieces.length === 2 && child.all_pieces.some(id => parts[model.pieces[id].part].kind === "tyre"))) {
        instruction = "Press the rim onto the axle from outside. Leave room for the wheel to spin.";
      } else if (step.sub_assemblies.some(child => child.all_pieces.length <= 3 && child.all_pieces.some(id => parts[model.pieces[id].part].kind === "wheel_axle"))) {
        instruction = "Fit the bearing with the long end of the axle pointing out.";
      }
      pages.push({
        label: `${name}${index + 1}`, assembly_name: name, sequence: shown, shown_count: shown.length, added, view: step.view,
        is_turned: index > 0 && step.view !== last_view, parts: [...counts.values()], attached, instruction,
      });
      last_view = step.view;
    });
  };
  walk(root, "");
  return pages;
}

/** A, B, ..., Z, AA, AB, ... */
function letters(index: number): string {
  return (index >= 26 ? letters(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));
}

/** A longer book is too large for one PDF file and for a printer. */
export const most_book_steps = 3000;
const page_width = 297;
const page_height = 210;
const paper_colour = "#dcedf7";
const inset_colour = "#fff3c4";

/** Make the PDF instruction book. */
export async function make_book(result: GenerationResult, title: string, pictures: PictureMaker, size_text: string, on_progress: (fraction: number) => void): Promise<Blob> {
  const pages = make_pages(result);
  if (pages.length > most_book_steps) {
    throw new Error(`This build has ${pages.length.toLocaleString("en-US")} steps. A PDF holds up to ${most_book_steps.toLocaleString("en-US")}. Follow the steps in the "Build steps" view, or make the model smaller.`);
  }
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
  const text = (value: string, x: number, y: number, size: number, options: { bold?: boolean; align?: "left" | "center" | "right" } = {}) => {
    pdf.setFont("helvetica", options.bold ? "bold" : "normal").setFontSize(size).setTextColor("#10222e").text(value, x, y, { align: options.align ?? "left" });
  };
  const paint = (colour: string, x: number, y: number, width: number, height: number, radius = 0) => pdf.setFillColor(colour).roundedRect(x, y, width, height, radius, radius, "F");
  const icon = (part: number, colour: number, x: number, y: number, size: number) => {
    pdf.addImage(pictures.part_icon(part, colour), "PNG", x, y, size, size, `icon-${part}-${colour}`, "FAST");
  };
  // jsPDF fonts have no characters outside Latin-1.
  const safe_title = title.replace(/[^\x20-\xff]/g, "?");

  paint("#ffd400", 0, 0, page_width, page_height);
  pdf.addImage(pictures.cover_picture(1500, 1200, "#ffd400"), "JPEG", 102, 15, 185, 148);
  text(safe_title.slice(0, 40), 16, 34, 30, { bold: true });
  text(`${result.model.pieces.length} pieces`, 16, 48, 16);
  text(`${pages.length} steps`, 16, 56, 16);
  text(`${size_text} (W x D x H)`, 16, 64, 12);
  text("LEGO is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this document.", 16, 200, 8);

  // Long builds get more pictures on each page.
  const [columns, rows] = pages.length > 160 ? [3, 2] : pages.length > 50 ? [2, 2] : [2, 1];
  const margin = 7;
  const cell_width = (page_width - margin * (columns + 1)) / columns;
  const cell_height = (page_height - margin * (rows + 1) - 5) / rows;
  for (let index = 0; index < pages.length; index++) {
    const slot = index % (columns * rows);
    if (slot === 0) {
      pdf.addPage();
      paint(paper_colour, 0, 0, page_width, page_height);
      text(String(pdf.getNumberOfPages()), page_width - 8, page_height - 4, 9, { align: "right" });
    }
    const page = pages[index];
    const x = margin + (slot % columns) * (cell_width + margin);
    const y = margin + Math.floor(slot / columns) * (cell_height + margin);
    const background = page.assembly_name ? inset_colour : paper_colour;
    if (page.assembly_name) paint(inset_colour, x, y, cell_width, cell_height, 3);
    // The parts box sits on top. The picture fills the rest.
    const icon_size = columns === 3 ? 11 : 14;
    const per_row = Math.max(1, Math.floor((cell_width - 26) / (icon_size + 2)));
    const box_rows = Math.ceil(page.parts.length / per_row);
    const box_height = page.parts.length > 0 ? box_rows * (icon_size + 5) + 2 : 9;
    const guidance = page.instruction ? pdf.setFont("helvetica", "normal").setFontSize(9).splitTextToSize(page.instruction, cell_width - 5) as string[] : [];
    const picture_height = cell_height - box_height - 4 - (guidance.length ? 4 * guidance.length + 5 : 0);
    const pixels = 5.5;
    pdf.addImage(
      pictures.step_picture(shown_pieces(page), new Set(page.added), page.view, Math.round((cell_width - 4) * pixels), Math.round(picture_height * pixels), background),
      "JPEG", x + 2, y + box_height + 3, cell_width - 4, picture_height,
    );
    text(page.label, x + 2, y + 10, columns === 3 ? 20 : 26, { bold: true });
    if (page.parts.length > 0) {
      const width = Math.min(per_row, page.parts.length) * (icon_size + 2) + 2;
      paint("#ffffff", x + 24, y + 1, width, box_height, 2);
      page.parts.forEach(({ part, colour, quantity }, order) => {
        const icon_x = x + 25 + (order % per_row) * (icon_size + 2);
        const icon_y = y + 2 + Math.floor(order / per_row) * (icon_size + 5);
        icon(part, colour, icon_x, icon_y, icon_size);
        text(`${quantity}x`, icon_x + 1, icon_y + icon_size + 3, 8, { bold: true });
      });
    } else {
      const lines = pdf.setFont("helvetica", "bold").setFontSize(11).splitTextToSize(`Attach ${attach_text(page)}`, cell_width - 28) as string[];
      lines.slice(0, 2).forEach((line, order) => text(line, x + 24, y + 5 + 5 * order, 11, { bold: true }));
    }
    guidance.forEach((line, i) => text(line, x + 2, y + cell_height - 2 - 4 * (guidance.length - i), 9));
    if (page.is_turned) text("Turn the model", x + cell_width - 2, y + cell_height - 2, 9, { bold: true, align: "right" });
    on_progress((index + 1) / pages.length);
    // Let the browser draw the progress bar.
    if (index % 4 === 3) await new Promise((resolve) => setTimeout(resolve));
  }

  if (result.model.joints.length > 0) {
    pdf.addPage();
    text("Moving parts", 12, 18, 18, { bold: true });
    text("The app tested each travel with the other joints at rest. Move one joint at a time.", 12, 27, 11);
    result.model.joints.forEach((joint, index) => {
      const y = 40 + index * 9;
      text(joint.name.replace(/[^\x20-\xff]/g, "?").slice(0, 40), 12, y, 12, { bold: true });
      text(travel_text(joint), 100, y, 12);
      if (joint.load !== undefined && joint.hold !== undefined && joint.load > joint.hold) text("The pin can slip from the weight. Support it.", 165, y, 10);
    });
  }

  const per_page = 40;
  result.bom.forEach(({ part, colour, quantity }, index) => {
    const slot = index % per_page;
    if (slot === 0) {
      pdf.addPage();
      text("Parts list", 12, 14, 18, { bold: true });
    }
    const x = 12 + (slot % 8) * 34.5;
    const y = 20 + Math.floor(slot / 8) * 37;
    icon(part, colour, x, y, 20);
    text(`${quantity}x`, x, y + 24, 11, { bold: true });
    text(`${parts[part].bricklink}`, x, y + 28, 8);
    text(colours[colour].name, x, y + 31.5, 7);
  });
  return pdf.output("blob");
}
