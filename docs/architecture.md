# Architecture

## Decisions

| Decision | Reason | Cost |
|---|---|---|
| The app runs fully in the browser. | It needs no server, and private files stay on the computer. | Very large models are limited by browser memory. |
| The engine is plain TypeScript without a screen dependency. | Tests, a web worker and a later server can all use it. | None. |
| The grid cell is 1 stud x 1 stud x 1 plate (8 x 8 x 3.2 mm). | All supported parts fit this grid. | Half-stud offsets are not possible. |
| Part, colour and element data come from Rebrickable. | Each piece in the output exists in that colour. | The data needs a refresh for new colours. |

## Pipeline

| Stage | File | Result |
|---|---|---|
| 1. Read | `src/input/load_model.ts` | Triangles in millimetres (`SceneGeometry`), or pixels (`RasterImage`). |
| 1a. Read STEP text | `src/input/step_text.ts` | Face colours, appearance names and body names. |
| 1b. Select components | `src/core/components.ts` | The source without the removed bodies. |
| 1c. Paint | `src/core/faces.ts`, `src/ui/paint_panel.ts` | A chosen catalog colour per triangle. |
| 2. Fill cells | `src/core/surface_field.ts`, `voxelize.ts`, `image_volume.ts` | `VoxelGrid` with a colour and a fill level per cell. |
| 3. Prepare | `src/core/prepare_volume.ts` | Joined bodies, hollow core, base plate. |
| 3b. Add joints | `src/core/articulate.ts` | One grid per rigid group, joint parts and planned travel. |
| 4. Place pieces | `src/core/layout.ts` | Slopes and side tiles first. Then bricks, plates and tiles. |
| 5. Connect | `src/core/connect.ts` | One body in which every piece holds. |
| 6. Check | `src/core/stability.ts` | Balance, weak joints and a score. |
| 6b. Test joints | `src/core/joint_test.ts` | Tested travel and pin load of each joint. |
| 7. Plan steps | `src/core/sequence.ts` | Tree of steps and sub-assemblies. |
| 7b. Show the build | `src/ui/timelapse.ts` | Camera path, falling pieces and a video file. |
| 7c. Paint bricks | `src/core/recolour.ts` | New piece colours with the same layout. |
| 8. Export | `src/core/exports.ts`, `src/ui/book.ts` | Parts lists, LDraw file, PDF. |

`src/core/generate.ts` joins the stages. It also searches for the size that meets the piece target or the cost ceiling.

## From source surface to cells

- `SurfaceField` samples up to three times per stud on each horizontal axis and once per plate vertically.
- Vertical rays count signed crossings separately for each body. The union of the resulting intervals gives the solid coverage. A reversed body cannot cancel another body. Explicit surface bodies and unbalanced rays contribute no solid intervals.
- The exterior flood reaches all six sides, including the underside. It treats enclosed spaces as solid. A recess can remain open from below. Small openings may close at the chosen grid resolution.
- Thin wall and pinhole repairs use nearby surface coverage. Hollowing preserves the bottom skin.
- Panels and ribs less than half a stud deep do not change a flat wall. Bricks cannot show them.
- Only visible surfaces give a cell its colour. A layer below another layer has no effect.
- The bottom and narrow gaps have less effect than the top and the sides.
- Repairs do not change the colour of a cell in plain view.

## Rules that keep the model buildable

- A joint exists only where a stud meets the bottom of a piece. Two pieces side by side do not hold.
- With automatic bases enabled, substantial disconnected regions on the ground can share a base. The engine tries short bridges for other nearby bodies and reports any omissions.
- The engine rebuilds small areas until all pieces form one body. It changes bricks to plates first. It changes colours or adds a support piece only when that fails.
- After reducing piece count, the engine tries local changes around high-load joints on static builds. It accepts fewer flagged joints only if the model stays connected and its stability score holds or improves. Alternative layouts prioritize connectivity and keeping the original details.
- A hollow ceiling closes by 2 studs per brick layer, so each brick rests on the layer below.
- A piece that hangs in the air goes into a sub-assembly with the piece that holds it.
- Side tiles use brick 22885. Five plates of height equal two studs, so a 2 x 2 tile fits exactly. Each sixth plate ties the wall together.

`test/check_build.ts` checks each rule again with separate code.

## Build envelope and large models

- `envelope_mm` in `src/core/types.ts` limits each axis to 96 inches. The grid allows 304 studs.
- `PieceGroups` in `connect.ts` updates the groups near a change only. A full search of a large model would be too slow.
- Collision tests skip pieces that are in distant blocks of 32 mm.
- Machines above 24 inches are rigid. One friction pin cannot carry the parts of a larger machine.
- Steps of very large builds hold more pieces, so that the book stays usable.
- A PDF book holds up to 3,000 steps.

## Screen flow

- A setting never starts a build. It marks the last build as out of date.
- The engine starts only with the button. The same button stops it.
- `Timelapse.set_time` is the same function for the player and the recorder. The video shows what the player shows.
- The recorder writes 1280 x 720 pixels at 30 frames per second. It uses MP4 if the browser can encode H.264.

## Moving models

- A joint splits the model into rigid groups. Each group gets its own layout, so no stud joins two groups.
- A turntable uses parts 3680 and 3679. A ring of smooth tiles carries the edge of the moving part.
- A hinge uses two 3700 bricks and one 2780 friction pin.
- A slide uses a keel between smooth tiles.
- A lift uses an upright axle, plates with holes (3709) and two bushes (3713).
- The engine cuts away a small part of a group when that part blocks the travel.
- `joint_test.ts` moves the finished pieces in small steps. It reports only the travel without a collision.
- The test moves one joint at a time. The sliders also test combined positions.
- A joint without enough space becomes rigid, and a note says so.
- `src/core/rigs.ts` handles joints that a person turns off.

## Examples

- Duck, House and Heart come from code in `src/core/samples.ts`.
- The other examples are small mesh files in `src/examples/`. The browser loads one only when a person selects it.
- Make an example file with `node tools/make_example.mjs <input.step or input.stl> <output.bin>`.
- Set the orientation and initial piece target in `example_settings` in `src/input/load_example.ts`. Add the import to `model_examples` in `src/ui/main.ts` and its button to `index.html`. Optional example palettes apply only to uncolored examples.

## Locks and color swaps

- The engine corrects the source size until each locked dimension is exact. The base and the tile layer count too.
- The grid sets the steps: 8 mm for width and depth, 3.2 mm for height.
- A color swap changes the cells before the layout, so each piece exists in its new color.
- A joint part without the chosen color uses black, white or gray.

## STEP files

- Open CASCADE tessellates the original STEP input. The importer keeps its face ranges, instance and face colours, converting linear RGB to sRGB.
- `step_text.ts` supplies names, solid or surface classification and missing colours where a body can be identified. A second pass with tagged colours can disambiguate similar bodies. Only the original pass supplies geometry.
- `body_ids` identify individual bodies for joints and volume filling. The UI assigns `part_ids` to whole bodies for removal and paint. The core can also group by appearance.
- `face_ids` come from the CAD triangle ranges. Older packed examples lack these ranges, so the reader infers face groups from shared vertex indices.
- A gray source colour always becomes black, white or a neutral gray.

## Paint

- `SceneGeometry.paint` holds one catalog colour per triangle. The value -1 keeps the colour of the file.
- `FaceFinder` uses CAD face IDs for single faces when available. Connected surfaces and mesh faces use welded edges, an angle threshold and appearance boundaries.
- Plane matching checks normals and point offsets. Colour matching compares paint or the vertex and texture colours at triangle centres in OKLab. Both modes can be limited to the clicked body.
- A painted face wins the cells that it shares with other faces, so an edge has the painted colour.
- A reduced palette always keeps the painted colours.
- Paint on finished bricks does not change the layout. A brick changes only if its part exists in that colour.
- A new build has other bricks, so it does not keep the paint on bricks.

## Known limits

- One friction pin holds about 15 newton millimetres. This value is an estimate, and no test supports it.
- A long robot arm can sink because of this limit. The notes give the positions that should hold.
- A load on a joint grows quickly with size. Keep a moving robot small.
- The slide has no stop at its ends.
- The app cannot read SOLIDWORKS files. Save them as STEP files.

- One picture gives a mosaic, a relief or a flat standing figure. It does not give a full 3D figure.
- OBJ files load without their MTL colours. Use GLB for colour.
- Compressed GLB files (Draco, Meshopt, KTX2) do not load.
- The catalog has 55 parts. Ten of them are joint parts. It has no curved slopes or wedges.
- Costs come from a formula in `catalog.ts`, not from market prices.
- Stability uses 1 newton per stud as a rule of thumb. No physical test supports this value.
- The Pick a Brick file uses the columns `elementId,quantity`. No upload has confirmed this format yet.

## Refresh the part data

1. Download `rb.db.xz` from <https://github.com/ojuuji/rb.db/releases>.
2. Extract the file.
3. Run `python3 -I tools/build_catalog.py rb.db src/core/catalog_data.json`.
4. Run `npm test`.
