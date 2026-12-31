/**
 * Convert a STEP or STL file into a small example file for the app.
 * Run: node tools/make_example.mjs <input.step or input.stl> <output.bin> [detail]
 * Detail is the largest surface error as a part of the model size. The default is 0.002.
 * Needs Node.js 22.18 or later. The colours are sRGB.
 * Layout after zlib: header length (uint32), header (JSON), indices (uint32), triangle colours (uint8), positions (int16).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import start_occt from "occt-import-js";
import { import_step } from "../src/input/step_text.ts";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

const [input, output, detail = "0.002"] = process.argv.slice(2);
const content = readFileSync(input);
const { root, meshes, colour_names } = input.toLowerCase().endsWith(".stl") ? read_stl(content) : await read_step(content);

async function read_step(bytes) {
  const occt = await start_occt();
  return import_step(occt, new Uint8Array(bytes), {
    linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: Number(detail), angularDeflection: 0.6,
  });
}

/** An STL file repeats each corner, so equal corners become one vertex. */
function read_stl(bytes) {
  const corners = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)).getAttribute("position").array;
  const vertices = new Map();
  const positions = [];
  const triangles = [];
  for (let at = 0; at < corners.length; at += 3) {
    const corner = corners.slice(at, at + 3);
    const key = corner.join();
    if (!vertices.has(key)) {
      vertices.set(key, positions.length / 3);
      positions.push(...corner);
    }
    triangles.push(vertices.get(key));
  }
  const mesh = { name: "", attributes: { position: { array: positions } }, index: { array: triangles } };
  return { root: { name: "", meshes: [0], children: [] }, meshes: [mesh], colour_names: {} };
}

const palette = [];
const colour_index = (colour) => {
  const key = colour ? colour.map((value) => Math.round(value * 255)).join() : "";
  const known = palette.indexOf(key);
  return known >= 0 ? known : palette.push(key) - 1;
};
const all = meshes.flatMap(({ attributes }) => attributes.position.array);
const largest = all.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
const step = largest / 32000;
const indices = [];
const triangle_colours = [];
const bodies = meshes.map(({ name, color, index, attributes, brep_faces, solid }) => {
  const first = triangle_colours.length;
  const faces = new Uint8Array(index.array.length / 3).fill(colour_index(color));
  for (const face of brep_faces ?? []) if (face.color) faces.fill(colour_index(face.color), face.first, face.last + 1);
  for (const value of index.array) indices.push(value);
  for (const value of faces) triangle_colours.push(value);
  return { name, solid, faces: brep_faces?.map(({first, last}) => [first, last]), vertices: attributes.position.array.length / 3, triangles: triangle_colours.length - first };
});
const strip = ({ name, meshes: own, children }) => ({ name, meshes: own, children: children.map(strip) });
const header = Buffer.from(JSON.stringify({ step, palette: palette.map((key) => (key ? key.split(",").map(Number) : null)), bodies, root: strip(root), colour_names }));
const padded = Buffer.concat([header, Buffer.alloc((4 - (header.length % 4)) % 4, " ")]);
const length = Buffer.alloc(4);
length.writeUInt32LE(padded.length);
const colours = Buffer.concat([Buffer.from(triangle_colours), Buffer.alloc(triangle_colours.length % 2)]);
const parts = [length, padded, Buffer.from(Uint32Array.from(indices).buffer), colours, Buffer.from(Int16Array.from(all, (value) => Math.round(value / step)).buffer)];
const file = deflateSync(Buffer.concat(parts), { level: 9 });
writeFileSync(output, file);
console.log(bodies.length, "bodies,", triangle_colours.length, "triangles,", file.length, "bytes");
