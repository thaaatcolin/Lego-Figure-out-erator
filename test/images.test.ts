import { expect, test } from "vitest";
import { colours } from "../src/core/catalog";
import { default_parameters, generate } from "../src/core/generate";
import { sample_heart } from "../src/core/samples";
import type { DesignParameters, RasterImage, Source } from "../src/core/types";
import { check_build } from "./check_build";

const heart: Source = { type: "image", image: sample_heart() };

/** A busy test picture: every cell can get its own colour. */
function noisy_picture(size: number): RasterImage {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let index = 0; index < size * size; index++) data.set([(index * 73) % 256, (index * 151) % 256, (index * 199) % 256, 255], 4 * index);
  return { width: size, height: size, data };
}

const cases: [string, Source, Partial<DesignParameters>][] = [
  ["mosaic", heart, { image_mode: "mosaic" }],
  ["mosaic with tiles", heart, { image_mode: "mosaic", use_tiles: true }],
  ["mosaic of noise", { type: "image", image: noisy_picture(24) }, { image_mode: "mosaic", dither: true, sizing: "size", max_width_mm: 192, max_depth_mm: 192 }],
  ["bricks only mosaic", heart, { image_mode: "mosaic", piece_style: "bricks", use_slopes: false }],
  ["relief", heart, { image_mode: "relief" }],
  ["standing", heart, { image_mode: "standing", target_pieces: 300 }],
  ["standing with one stud of depth", heart, { image_mode: "standing", image_depth_studs: 1, target_pieces: 150 }],
];

test.each(cases)("%s gives a valid build", (_, source, changes) => {
  const result = generate(source, { ...default_parameters, ...changes });
  expect(check_build(result)).toEqual([]);
});

test("a red picture gives red bricks", () => {
  const { model } = generate(heart, { ...default_parameters, target_pieces: 200 });
  const red = colours.findIndex((colour) => colour.name === "Red");
  expect(model.pieces.some((piece) => piece.colour === red)).toBe(true);
});
