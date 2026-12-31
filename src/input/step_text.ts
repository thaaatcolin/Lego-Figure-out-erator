/**
 * Reads names and colours straight from the text of a STEP file.
 * The STEP library gives exact geometry, but it loses the colour of each face and the names of the bodies.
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
  /** Statement of the solid or surface model. The shells of one surface model have the same number. */
  solid: number;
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

/** Visit each statement: `#id = type(text)`. The text starts after the first bracket. */
function visit_statements(text: string, visit: (id: number, type: string, start: number, text_start: number, end: number) => void): void {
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
    if (head) visit(Number(head[1]), head[2], at, at + head[0].length, end);
    at = end + 1;
  }
}

/** Read the statements of the types above. Points and curves are most of the file, so skip them quickly. */
function read_entities(text: string): { entities: Map<number, Entity>; last_id: number } {
  const entities = new Map<number, Entity>();
  let last_id = 0;
  visit_statements(text, (id, type, _, text_start, end) => {
    if (id > last_id) last_id = id;
    if (body_types.has(type) || shell_types.has(type) || style_types.has(type) || colour_types.has(type) || other_types.has(type)) entities.set(id, { type, text: text.slice(text_start, end) });
  });
  return { entities, last_id };
}

const without_strings = (text: string) => text.replace(/'[^']*'/g, "''");
const references = (text: string) => Array.from(without_strings(text).matchAll(/#(\d+)/g), (match) => Number(match[1]));
/** First strings of a statement, with the STEP codes for other characters. */
const strings = (text: string) => Array.from(text.matchAll(/'((?:[^']|'')*)'/g), (match) => decode_string(match[1]));

function decode_string(text: string): string {
  return text
    .replace(/''/g, "'")
    .replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, codes: string) => (codes.match(/.{4}/g) ?? []).map((code) => String.fromCharCode(parseInt(code, 16))).join(""))
    .replace(/\\X\\([0-9A-F]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .trim();
}

interface StepText {
  bodies: StepBody[];
  /** The file with new colours. The colour of each body is its number, so that the library reports which body a mesh shows. */
  tagged: Uint8Array | undefined;
  /** A large file as several smaller files. Each one has the full assembly, but only some of the bodies. */
  pieces: { content: Uint8Array; bodies: Set<number> }[];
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

export function read_step_text(content: Uint8Array, piece_size = largest_piece): StepText {
  const text = new TextDecoder("latin1").decode(content);
  const { entities, last_id } = read_entities(text);
  const colour_of = make_colour_finder(entities);
  /** Colour of each styled face, shell, body or representation. */
  const styled = new Map<number, StepColour>();
  /** A surface model can hold many shells. The library reports each shell, so each one is a body here. */
  const bodies: { id: number; holder_id: number; name: string; shells: number[] }[] = [];
  const products = find_products(entities);
  let context: number | undefined;
  let has_overrides = false;
  for (const [id, entity] of entities) {
    if (body_types.has(entity.type)) {
      const name = strings(entity.text)[0] ?? "";
      const shells = references(entity.text);
      if (entity.type === "SHELL_BASED_SURFACE_MODEL" && shells.length > 1) for (const shell of shells) bodies.push({ id: shell, holder_id: id, name, shells: [shell] });
      else bodies.push({ id, holder_id: id, name, shells });
    }
    if (entity.type === presentation) context ??= references(entity.text).at(-1);
    has_overrides ||= entity.type === "OVER_RIDING_STYLED_ITEM";
    if (entity.type !== "STYLED_ITEM" && entity.type !== "OVER_RIDING_STYLED_ITEM") continue;
    const ids = references(entity.text);
    // The styles come first, then the item. An overriding style has one more reference at the end.
    const item = entity.type === "STYLED_ITEM" ? ids.at(-1) : ids.at(-2);
    const colour = colour_of(ids.slice(0, entity.type === "STYLED_ITEM" ? -1 : -2));
    if (item !== undefined && colour) styled.set(item, colour);
  }

  const result = bodies.map(({ id, holder_id, name, shells }): StepBody => {
    const holder = products.get(holder_id);
    const colour = styled.get(id) ?? styled.get(holder_id) ?? (holder && styled.get(holder.representation));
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
    for (const shell of shells) visit(shell, colour);
    return { product: holder?.product ?? "", name: /^none$/i.test(name) ? "" : name, solid: holder_id, colour, faces };
  });
  // An assembly can give one copy of a part its own colour. Only the library can read those, so its colours must stay.
  const can_tag = !has_overrides && context !== undefined && bodies.length > 0 && bodies.length <= tag_levels ** 3;
  if (!can_tag) return { bodies: result, tagged: undefined, pieces: [] };
  const ids = bodies.map(({ id }) => id);
  if (content.length > piece_size) return { bodies: result, tagged: undefined, pieces: split_file(text, ids, bodies.map(({ holder_id }) => holder_id), last_id, context!, piece_size) };
  return { bodies: result, tagged: tag_bodies(content, ids, last_id, context!), pieces: [] };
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
      const values = without_strings(entity.text).match(/-?\d+\.?\d*(?:E[-+]?\d+)?/gi)?.map(Number) ?? [];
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

/** Statements that give each of these bodies the colour of its number. */
function make_tags(ids: number[], bodies: Iterable<number>, last_id: number, context: number): string {
  let next = last_id;
  const lines: string[] = [];
  const add = (text: string) => {
    lines.push(`#${++next}=${text};`);
    return `#${next}`;
  };
  const items = Array.from(bodies, (body) => {
    const colour = add(`COLOUR_RGB('',${tag_colour(body).map((value) => value.toFixed(8)).join(",")})`);
    const area = add(`SURFACE_STYLE_FILL_AREA(${add(`FILL_AREA_STYLE('',(${add(`FILL_AREA_STYLE_COLOUR('',${colour})`)}))`)})`);
    const style = add(`PRESENTATION_STYLE_ASSIGNMENT((${add(`SURFACE_STYLE_USAGE(.BOTH.,${add(`SURFACE_SIDE_STYLE('',(${area}))`)})`)}))`);
    return add(`STYLED_ITEM('',(${style}),#${ids[body]})`);
  });
  add(`${presentation}('',(${items.join(",")}),#${context})`);
  return `${lines.join("\n")}\n`;
}

/** The STEP library fails without an error when its memory is full. Files of this size, in bytes, are safe. */
const largest_piece = 60e6;

/** Statements that describe the assembly. All other statements are necessary only if one of these uses them. */
const structure_types = new Set(["SHAPE_DEFINITION_REPRESENTATION", "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION", "SHAPE_REPRESENTATION_RELATIONSHIP", "APPLICATION_PROTOCOL_DEFINITION"]);

/** Divide a file between its bodies. A piece is larger than the limit only if one body is. */
function split_file(text: string, ids: number[], solids: number[], last_id: number, context: number, piece_size: number): StepText["pieces"] {
  const starts = new Uint32Array(last_id + 1);
  const ends = new Uint32Array(last_id + 1);
  const roots = [context];
  /** Representations, which list the bodies of a part. */
  const holders = new Set<number>();
  visit_statements(text, (id, type, start, _, end) => {
    starts[id] = start;
    ends[id] = end + 1;
    if (structure_types.has(type)) roots.push(id);
    if (type.endsWith("SHAPE_REPRESENTATION")) holders.add(id);
  });
  const body_ids = new Set(solids);
  /** Piece or body that used each statement last. */
  const visited = new Int32Array(last_id + 1);
  let visit_number = 0;
  /** All statements that these statements need. The bodies of a representation are not included. */
  const collect = (from: number[]) => {
    visit_number++;
    const found: number[] = [];
    const waiting = [...from];
    while (waiting.length > 0) {
      const id = waiting.pop()!;
      if (visited[id] === visit_number || !ends[id]) continue;
      visited[id] = visit_number;
      found.push(id);
      const is_holder = holders.has(id);
      for (let at = text.indexOf("#", text.indexOf("=", starts[id])); at >= 0 && at < ends[id]; at = text.indexOf("#", at + 1)) {
        let next = 0;
        for (let digit = text.charCodeAt(at + 1) - 48; digit >= 0 && digit <= 9; digit = text.charCodeAt(++at + 1) - 48) next = 10 * next + digit;
        if (next <= last_id && !(is_holder && body_ids.has(next))) waiting.push(next);
      }
    }
    return found;
  };
  const size_of = (found: number[]) => found.reduce((size, id) => size + ends[id] - starts[id], 0);
  const structure_size = size_of(collect(roots));
  const groups: number[][] = [];
  let size = Infinity;
  solids.forEach((id, body) => {
    // The shells of one surface model stay together.
    const is_same = body > 0 && solids[body - 1] === id;
    const own = is_same ? 0 : size_of(collect([id]));
    if (!is_same && size + own > piece_size) {
      groups.push([]);
      size = structure_size;
    }
    groups.at(-1)!.push(body);
    size += own;
  });

  const encoder = new TextEncoder();
  const header = text.slice(0, text.indexOf("DATA;") + 5);
  return groups.map((group) => {
    const kept = new Set(group.map((body) => solids[body]));
    const statements = collect([...roots, ...kept]).sort((first, second) => first - second).map((id) => {
      const statement = text.slice(starts[id], ends[id]).trim();
      if (!holders.has(id)) return statement;
      return statement.replace(/#(\d+)\s*,?/g, (match, item: string) => (body_ids.has(Number(item)) && !kept.has(Number(item)) ? "" : match)).replace(/,\s*\)/g, ")");
    });
    return { content: encoder.encode(`${header}\n${statements.join("\n")}\n${make_tags(ids, group, last_id, context)}ENDSEC;\nEND-ISO-10303-21;\n`), bodies: new Set(group) };
  });
}

/** Turn off the styles of the file, and give each body the colour of its number. */
function tag_bodies(content: Uint8Array, ids: number[], last_id: number, context: number): Uint8Array {
  const encoder = new TextEncoder();
  const extra = encoder.encode(make_tags(ids, ids.keys(), last_id, context));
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

/** Read a STEP file with its bodies, faces, names and appearances. Each piece of a large file gets a new reader, because a reader does not release its memory. */
export async function import_step(start_reader: () => Promise<StepReader>, content: Uint8Array, settings: Record<string, unknown>, piece_size?: number): Promise<StepScene> {
  const { bodies, tagged, pieces } = read_step_text(content, piece_size);
  const colour_names: Record<string, string> = {};
  const meshes: StepMesh[] = [];
  if (pieces.length === 0) await read_piece(tagged ?? content, tagged ? new Set(bodies.keys()) : undefined);
  for (let piece = pieces.shift(); piece; piece = pieces.shift()) await read_piece(piece.content, piece.bodies);
  if (meshes.length > 0 && meshes.every(({ index }) => index.array.length === 0)) throw new Error("The STEP file is too large for this app. Remove small parts from it, then export it again.");
  return { meshes, root: { name: "", meshes: [], children: [] }, colour_names };

  /** With tags, the colour of each mesh gives its body. */
  async function read_piece(text: Uint8Array, tags: Set<number> | undefined): Promise<void> {
    const result = (await start_reader()).ReadStepFile(text, settings);
    if (!result.success) throw new Error("The STEP file could not be read.");
    const names = name_bodies(result.meshes, result.root);
    const uses = new Map<string, number>();
    const own_bodies = tags ? bodies.filter((_, body) => tags.has(body)) : bodies;
    const shells = tags ? match_shells(result.meshes, result.root, own_bodies) : new Map<number, StepBody>();
    result.meshes.forEach((mesh, index) => {
      const faces = mesh.brep_faces ?? [];
      const body = shells.get(index) ?? find_body(mesh, faces.length, names[index]);
      const own_colour = mesh.color && !tags ? (mesh.color.map(linear_to_srgb) as StepColour["rgb"]) : undefined;
      if (!body) {
        meshes.push({ ...mesh, name: names[index], color: own_colour, brep_faces: faces.map((face) => ({ ...face, color: null })) });
        return;
      }
      const is_mixed = new Set(body.faces.map((colour) => colour && colour_key(colour.rgb))).size > 1;
      for (const colour of [body.colour, ...body.faces]) if (colour?.name) colour_names[colour_key(colour.rgb)] ??= colour.name;
      meshes.push({
        ...mesh,
        name: tags ? full_name(body) : names[index],
        color: own_colour ?? body.colour?.rgb,
        brep_faces: faces.map((face, at) => ({ ...face, color: own_colour && !is_mixed ? null : (body.faces[at]?.rgb ?? null) })),
      });
    });

    /** The library reports no tag for bodies that share one part. Then the number of faces identifies the body. */
    function find_body(mesh: StepMesh, face_count: number, name: string): StepBody | undefined {
      const tag = tags && mesh.color ? bodies[body_of_tag(mesh.color)] : undefined;
      if (tag?.faces.length === face_count) return tag;
      const equal = own_bodies.filter(({ faces }) => faces.length === face_count);
      const in_part = equal.filter(({ product }) => product !== "" && (name === product || name.startsWith(`${product} / `)));
      const same = in_part.length > 0 ? in_part : equal;
      const key = `${face_count} ${in_part[0]?.product ?? ""}`;
      const used = uses.get(key) ?? 0;
      uses.set(key, used + 1);
      return same.length === 1 || tags ? same[used % same.length] : undefined;
    }
  }

  function full_name({ product, name }: StepBody): string {
    const is_shared = product !== "" && bodies.filter((other) => other.product === product).length > 1;
    return (is_shared && name && name !== product ? `${product} / ${name}` : product || name) || "Body";
  }
}

/** The library ignores the tags of shells, but it keeps their order. So the number of faces in each shell identifies the surface model. */
function match_shells(meshes: StepMesh[], root: StepNode, bodies: StepBody[]): Map<number, StepBody> {
  const models = new Map<number, StepBody[]>();
  for (const body of bodies) models.set(body.solid, [...(models.get(body.solid) ?? []), body]);
  const result = new Map<number, StepBody>();
  const visit = (node: StepNode) => {
    const shells = node.meshes.filter((mesh) => !meshes[mesh].color);
    const model = [...models.values()].find((own) => own.length > 1 && own.length === shells.length && own.every(({ faces }, at) => faces.length === meshes[shells[at]].brep_faces?.length));
    if (model) shells.forEach((mesh, at) => result.set(mesh, model[at]));
    node.children.forEach(visit);
  };
  visit(root);
  return result;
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
