/**
 * Reads names and colours straight from the text of a STEP file.
 * Supplements the tessellated model when the STEP reader omits names or colours.
 */

export interface StepColour {
  /** sRGB, 0..1. */
  rgb: [number, number, number];
  /** Appearance name, such as "Glass - Smoked". Empty when the file has none. */
  name: string;
}

/** One solid or surface body as the file defines it. An assembly can use it many times. */
export interface StepBody {
  /** Name of the product that holds the body. */
  product: string;
  name: string;
  solid: boolean;
  colour: StepColour | undefined;
  /** One entry per face, in file order. Without a face colour, the entry holds the body colour. */
  faces: (StepColour | undefined)[];
}

const body_types = new Set(["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "SHELL_BASED_SURFACE_MODEL", "FACETED_BREP"]);
const shell_types = new Set(["CLOSED_SHELL", "OPEN_SHELL", "ORIENTED_CLOSED_SHELL"]);
const style_types = new Set([
  "PRESENTATION_STYLE_ASSIGNMENT", "PRESENTATION_STYLE_BY_CONTEXT", "SURFACE_STYLE_USAGE", "SURFACE_SIDE_STYLE", "SURFACE_STYLE_FILL_AREA",
  "SURFACE_STYLE_RENDERING", "SURFACE_STYLE_RENDERING_WITH_PROPERTIES", "FILL_AREA_STYLE", "FILL_AREA_STYLE_COLOUR",
]);
const colour_types = new Set(["COLOUR_RGB", "DRAUGHTING_PRE_DEFINED_COLOUR"]);
const presentation = "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION";
const other_types = new Set([
  "STYLED_ITEM", "OVER_RIDING_STYLED_ITEM", "ADVANCED_BREP_SHAPE_REPRESENTATION", "MANIFOLD_SURFACE_SHAPE_REPRESENTATION", "FACETED_BREP_SHAPE_REPRESENTATION", "SHAPE_REPRESENTATION",
  "SHAPE_REPRESENTATION_RELATIONSHIP", "SHAPE_DEFINITION_REPRESENTATION", "PRODUCT_DEFINITION_SHAPE", "PRODUCT_DEFINITION", "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS",
  "PRODUCT_DEFINITION_FORMATION", "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE", "PRODUCT", presentation,
]);
const named_colours: Record<string, [number, number, number]> = {
  red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], yellow: [1, 1, 0], magenta: [1, 0, 1], cyan: [0, 1, 1], black: [0, 0, 0], white: [1, 1, 1],
};

interface Entity {
  type: string;
  text: string;
}

/** Read the statements of the types above. Points and curves are most of the file, so skip them quickly. */
function read_entities(text: string): { entities: Map<number, Entity>; last_id: number } {
  const entities = new Map<number, Entity>();
  let last_id = 0;
  let at = Math.max(0, text.indexOf("DATA;")) + 5;
  while (at < text.length) {
    let end = text.indexOf(";", at);
    if (end < 0) break;
    // A name can hold a semicolon. Then the number of quotes before it is odd.
    let quote = text.indexOf("'", at);
    while (quote >= 0 && quote < end) {
      const closing = text.indexOf("'", quote + 1);
      if (closing < 0) break;
      if (closing > end) end = text.indexOf(";", closing);
      quote = text.indexOf("'", closing + 1);
    }
    if (end < 0) break;
    const head = /^\s*#(\d+)\s*=\s*([A-Z0-9_]*)\s*\(/.exec(text.slice(at, Math.min(end, at + 100)));
    if (head) {
      const id = Number(head[1]);
      if (id > last_id) last_id = id;
      const type = head[2];
      if (body_types.has(type) || shell_types.has(type) || style_types.has(type) || colour_types.has(type) || other_types.has(type)) entities.set(id, { type, text: text.slice(at + head[0].length, end) });
    }
    at = end + 1;
  }
  return { entities, last_id };
}

const without_strings = (text: string) => text.replace(/'[^']*'/g, "''");
const references = (text: string) => Array.from(without_strings(text).matchAll(/#(\d+)/g), (match) => Number(match[1]));
/** First strings of a statement, with the STEP codes for other characters. */
const strings = (text: string) => Array.from(text.matchAll(/'((?:[^']|'')*)'/g), (match) => decode_string(match[1]));

function decode_string(text: string): string {
  return text
    .replace(/''/g, "'")
    .replace(/\\X2\\([0-9A-F]+)\\X0\\/g, (_, codes: string) => (codes.match(/.{4}/g) ?? []).map((code) => String.fromCharCode(parseInt(code, 16))).join(""))
    .replace(/\\X\\([0-9A-F]{2})/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .trim();
}

interface StepText {
  bodies: StepBody[];
  /** The file with new colours. The colour of each body is its number, so that the library reports which body a mesh shows. */
  tagged: Uint8Array | undefined;
}

const tag_levels = 32;

/** The colour that stands for a body number. The steps are large, so rounding cannot change the number. */
function tag_colour(body: number): number[] {
  return [body % tag_levels, Math.floor(body / tag_levels) % tag_levels, Math.floor(body / tag_levels ** 2)].map((level) => (level + 0.5) / tag_levels);
}

/** Body number from the linear colour that the library gives. */
function body_of_tag(linear: [number, number, number]): number {
  const [low, middle, high] = linear.map((value) => Math.floor(linear_to_srgb(value) * tag_levels));
  return low + tag_levels * (middle + tag_levels * high);
}

export function linear_to_srgb(value: number): number {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}

export function read_step_text(content: Uint8Array, make_tags = true): StepText {
  const { entities, last_id } = read_entities(new TextDecoder("latin1").decode(content));
  const colour_of = make_colour_finder(entities);
  /** Colour of each styled face, shell, body or representation. */
  const styled = new Map<number, StepColour>();
  const bodies: { id: number; entity: Entity }[] = [];
  const products = find_products(entities);
  let context: number | undefined;
  let has_overrides = false;
  for (const [id, entity] of entities) {
    if (body_types.has(entity.type)) bodies.push({ id, entity });
    if (entity.type === presentation) context ??= references(entity.text).at(-1);
    has_overrides ||= entity.type === "OVER_RIDING_STYLED_ITEM";
    if (entity.type !== "STYLED_ITEM" && entity.type !== "OVER_RIDING_STYLED_ITEM") continue;
    const ids = references(entity.text);
    // The styles come first, then the item. An overriding style has one more reference at the end.
    const item = entity.type === "STYLED_ITEM" ? ids.at(-1) : ids.at(-2);
    const colour = colour_of(ids.slice(0, entity.type === "STYLED_ITEM" ? -1 : -2));
    if (item !== undefined && colour) styled.set(item, colour);
  }

  const result = bodies.map(({ id, entity }): StepBody => {
    const holder = products.get(id);
    const colour = styled.get(id) ?? (holder && styled.get(holder.representation));
    const faces: StepBody["faces"] = [];
    const visit = (shell: number, inherited: StepColour | undefined) => {
      const own = styled.get(shell) ?? inherited;
      const item = entities.get(shell);
      if (!item) return;
      for (const child of references(item.text)) {
        if (item.type === "ORIENTED_CLOSED_SHELL") visit(child, own);
        else faces.push(styled.get(child) ?? own);
      }
    };
    for (const shell of references(entity.text)) visit(shell, colour);
    return { product: holder?.product ?? "", name: strings(entity.text)[0] ?? "", solid: entity.type !== "SHELL_BASED_SURFACE_MODEL", colour, faces };
  });
  // An assembly can give one copy of a part its own colour. Only the library can read those, so its colours must stay.
  const can_tag = make_tags && !has_overrides && context !== undefined && bodies.length > 0 && bodies.length <= tag_levels ** 3;
  return { bodies: result, tagged: can_tag ? tag_bodies(content, bodies.map(({ id }) => id), last_id, context!) : undefined };
}

function make_colour_finder(entities: Map<number, Entity>): (ids: number[]) => StepColour | undefined {
  const known = new Map<number, StepColour | undefined>();
  const find = (id: number): StepColour | undefined => {
    if (known.has(id)) return known.get(id);
    known.set(id, undefined);
    const entity = entities.get(id);
    let colour: StepColour | undefined;
    if (entity && colour_types.has(entity.type)) {
      const name = strings(entity.text)[0] ?? "";
      const values = without_strings(entity.text).match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:E[-+]?\d+)?/gi)?.map(Number) ?? [];
      const rgb = entity.type === "COLOUR_RGB" && values.length >= 3 ? values.slice(-3).map((value) => Math.min(1, Math.max(0, value))) as StepColour["rgb"] : named_colours[name.toLowerCase()];
      if (rgb) colour = { rgb, name: /^(none|colou?r|\d*)$/i.test(name) || /^custom\b/i.test(name) ? "" : name };
    } else if (entity && style_types.has(entity.type)) colour = find_first(references(entity.text));
    known.set(id, colour);
    return colour;
  };
  const find_first = (ids: number[]) => {
    for (const id of ids) {
      const colour = find(id);
      if (colour) return colour;
    }
    return undefined;
  };
  return find_first;
}

/** Product name and shape representation of each body. */
function find_products(entities: Map<number, Entity>): Map<number, { product: string; representation: number }> {
  const names = new Map<number, string>();
  const links = new Map<number, number[]>();
  const link = (from: number, to: number) => links.set(from, [...(links.get(from) ?? []), to]);
  const product_of = (id: number, depth = 0): string | undefined => {
    const entity = entities.get(id);
    if (!entity || depth > 5) return undefined;
    if (entity.type === "PRODUCT") return strings(entity.text)[1] || strings(entity.text)[0] || "";
    if (!entity.type.startsWith("PRODUCT_DEFINITION")) return undefined;
    for (const next of references(entity.text)) {
      const name = product_of(next, depth + 1);
      if (name !== undefined) return name;
    }
    return undefined;
  };
  for (const { type, text } of entities.values()) {
    const [first, second] = references(text);
    if (type === "SHAPE_DEFINITION_REPRESENTATION") {
      const name = product_of(first);
      if (name) names.set(second, name);
    } else if (type === "SHAPE_REPRESENTATION_RELATIONSHIP") {
      link(first, second);
      link(second, first);
    }
  }
  const result = new Map<number, { product: string; representation: number }>();
  for (const [id, { type, text }] of entities) {
    if (!type.endsWith("SHAPE_REPRESENTATION")) continue;
    const product = names.get(id) ?? links.get(id)?.map((other) => names.get(other)).find((name) => name !== undefined) ?? "";
    for (const item of references(text)) if (body_types.has(entities.get(item)?.type ?? "")) result.set(item, { product, representation: id });
  }
  return result;
}

/** Turn off the styles of the file, and give each body the colour of its number. */
function tag_bodies(content: Uint8Array, ids: number[], last_id: number, context: number): Uint8Array {
  let next = last_id;
  const lines: string[] = [];
  const add = (text: string) => {
    lines.push(`#${++next}=${text};`);
    return `#${next}`;
  };
  const items = ids.map((id, body) => {
    const colour = add(`COLOUR_RGB('',${tag_colour(body).map((value) => value.toFixed(8)).join(",")})`);
    const area = add(`SURFACE_STYLE_FILL_AREA(${add(`FILL_AREA_STYLE('',(${add(`FILL_AREA_STYLE_COLOUR('',${colour})`)}))`)})`);
    const style = add(`PRESENTATION_STYLE_ASSIGNMENT((${add(`SURFACE_STYLE_USAGE(.BOTH.,${add(`SURFACE_SIDE_STYLE('',(${area}))`)})`)}))`);
    return add(`STYLED_ITEM('',(${style}),#${id})`);
  });
  add(`${presentation}('',(${items.join(",")}),#${context})`);
  const encoder = new TextEncoder();
  const extra = encoder.encode(`${lines.join("\n")}\n`);
  const end = last_index_of(content, encoder.encode("ENDSEC"));
  const tagged = new Uint8Array(content.length + extra.length);
  tagged.set(content.subarray(0, end));
  replace_word(tagged.subarray(0, end), encoder.encode("STYLED_ITEM"), encoder.encode("UNUSED_ITEM"));
  tagged.set(extra, end);
  tagged.set(content.subarray(end), end + extra.length);
  return tagged;
}

function matches_at(content: Uint8Array, word: Uint8Array, at: number): boolean {
  for (let index = 0; index < word.length; index++) if (content[at + index] !== word[index]) return false;
  return true;
}

function last_index_of(content: Uint8Array, word: Uint8Array): number {
  for (let at = content.length - word.length; at >= 0; at--) if (matches_at(content, word, at)) return at;
  return content.length;
}

/** Both words have the same length. */
function replace_word(content: Uint8Array, word: Uint8Array, next: Uint8Array): void {
  for (let at = content.indexOf(word[0]); at >= 0; at = content.indexOf(word[0], at + 1)) if (matches_at(content, word, at)) content.set(next, at);
}

export interface StepNode {
  name: string;
  meshes: number[];
  children: StepNode[];
}

export interface StepMesh {
  name?: string;
  solid?: boolean;
  color?: [number, number, number];
  attributes: { position: { array: number[] } };
  index: { array: number[] };
  brep_faces?: { first: number; last: number; color: [number, number, number] | null }[];
}

export interface StepScene {
  /** Colours are sRGB, 0..1. */
  meshes: StepMesh[];
  root: StepNode;
  /** Appearance names. The key is the colour as "red,green,blue", 0..255. */
  colour_names: Record<string, string>;
}

interface StepReader {
  ReadStepFile(content: Uint8Array, settings: Record<string, unknown>): { success: boolean; meshes: StepMesh[]; root: StepNode };
}

export const colour_key = (rgb: number[]) => rgb.map((value) => Math.round(value * 255)).join(",");

/** Read a STEP file with its bodies, faces, names and appearances. */
export function import_step(reader: StepReader, content: Uint8Array, settings: Record<string, unknown>, report?: (stage: string, fraction: number) => void): StepScene {
  const { bodies, tagged } = read_step_text(content);
  report?.("Reading STEP geometry" + (bodies.length ? ` · ${bodies.length} bodies` : ""), 0.25);
  // Always keep the original OCCT geometry, instance colors and face colors. The optional
  // tagged read only disambiguates bodies that have the same name and face count.
  const result = reader.ReadStepFile(content, settings);
  if (!result.success) throw new Error("The STEP file could not be read.");
  const names = name_bodies(result.meshes, result.root);
  const colour_names: Record<string, string> = {};
  const by_count = new Map<number, StepBody[]>();
  for (const body of bodies) {
    const count = body.faces.length;
    if (!by_count.has(count)) by_count.set(count, []);
    by_count.get(count)!.push(body);
  }
  let ids: StepMesh[] | undefined;
  const srgb = (linear: StepColour["rgb"]) => linear.map(linear_to_srgb) as StepColour["rgb"];
  const meshes = result.meshes.map((mesh, index): StepMesh => {
    const faces = mesh.brep_faces ?? [];
    const body = find_body(mesh, index, faces.length);
    const own_colour = mesh.color && srgb(mesh.color);
    const is_mixed = body && new Set(body.faces.map((colour) => colour && colour_key(colour.rgb))).size > 1;
    if (body) for (const colour of [body.colour, ...body.faces]) if (colour?.name) colour_names[colour_key(colour.rgb)] ??= colour.name;
    return {
      ...mesh,
      name: body && (body.name || body.product) && tagged ? full_name(body) : names[index],
      solid: body?.solid,
      color: own_colour ?? body?.colour?.rgb,
      brep_faces: faces.map((face, at) => ({
        ...face,
        color: face.color ? srgb(face.color) : own_colour && !is_mixed ? null : (body?.faces[at]?.rgb ?? null),
      })),
    };
  });
  return { meshes, root: { name: "", meshes: [], children: [] }, colour_names };

  function full_name({ product, name }: StepBody): string {
    const is_shared = product !== "" && bodies.filter((other) => other.product === product).length > 1;
    return (is_shared && name && name !== product ? `${product} / ${name}` : product || name) || "Body";
  }

  function find_body(mesh: StepMesh, index: number, count: number): StepBody | undefined {
    const same = by_count.get(count);
    if (!same || same.length === 1) return same?.[0];
    const named = same.filter(({ name, product }) => (name && name === mesh.name) || (product && product === names[index]));
    if (named.length === 1) return named[0];
    if (!tagged) return undefined;
    if (!ids) {
      try {
        report?.("Matching repeated bodies and their colors", 0.66);
        const pass = reader.ReadStepFile(tagged, settings);
        ids = pass.success && pass.meshes.length === result.meshes.length ? pass.meshes : [];
      } catch {
        ids = [];
      }
    }
    const match = ids[index];
    if (!match?.color || mesh.index.array.length !== match.index.array.length) return undefined;
    const tag = bodies[body_of_tag(match.color)];
    return tag?.faces.length === count ? tag : undefined;
  }
}

/** A name for each mesh: the part in the assembly, then the body in the part. */
export function name_bodies(meshes: StepMesh[], root: StepNode): string[] {
  const names = meshes.map(({ name }, index) => name || `Body ${index + 1}`);
  const visit = (node: StepNode) => {
    node.meshes.forEach((mesh, index) => {
      if (!node.name) return;
      const own = meshes[mesh].name;
      names[mesh] = node.meshes.length === 1 ? node.name : `${node.name} / ${own && own !== node.name ? own : index + 1}`;
    });
    node.children.forEach(visit);
  };
  visit(root);
  return names;
}
