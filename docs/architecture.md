# Architecture

## Decisions

| Decision | Reason | Cost |
|---|---|---|
| The app runs fully in the browser. | It needs no server, and private files stay on the computer. | Very large models are limited by browser memory. |
| The engine is plain TypeScript without a screen dependency. | Tests, a web worker and a later server can all use it. | None. |
| The grid cell is 1 stud x 1 stud x 1 plate (8 x 8 x 3.2 mm). | Rectangular construction uses one lattice. | Side-mounted wheels and axles need explicit metric offsets from their host bricks. |
| Part, colour and element data come from Rebrickable. | Each piece in the output exists in that colour. | The data needs a refresh for new colours. |

## Pipeline

| Stage | File | Result |
|---|---|---|
| 1. Read | `src/input/load_model.ts`, `scene.ts`, `step.worker.ts` | Triangles in millimetres (`SceneGeometry`), or pixels (`RasterImage`). |
| 1a. Read STEP text | `src/input/step_text.ts`, `planar_step.ts` | CAD faces, solid and surface bodies, instances and appearances. |
| 1b. Select components | `src/core/components.ts` | The source without the removed bodies. |
| 1c. Select and paint | `src/core/faces.ts`, `features.ts`, `src/ui/paint_panel.ts` | Material, face, paint and detail masks per triangle. |
| 2. Fill cells | `src/core/surface_field.ts`, `voxelize.ts`, `image_volume.ts` | `VoxelGrid` with a colour and a fill level per cell. |
| 3. Prepare | `src/core/prepare_volume.ts` | Joined bodies, hollow core, base plate. |
| 3a. Fit hardware | `src/core/wheels.ts`, `wheel_parts.ts`, `lids.ts` | Wheel wells with reserved bearings or a tiled seat and an independent cover. |
| 3b. Add joints | `src/core/articulate.ts` | One grid per rigid group, joint parts and planned travel. |
| 4. Place pieces | `src/core/layout.ts`, `special.ts` | Reserve hardware, fit glazing, bows and slopes, then place rectangular parts. |
| 5. Connect | `src/core/connect.ts`, `brace.ts` | Repair and reduce each group. Check mounts after shaped substitutions. Try alternative layouts and local bracing. |
| 6. Check | `src/core/stability.ts` | Balance, weak joints and a score. |
| 6b. Test joints | `src/core/joint_test.ts` | Tested travel and pin load of each joint. |
| 6c. Use stock | `src/core/inventory.ts`, `stock_layout.ts` | Verified substitutions, owned quantities and a purchase list. |
| 7. Plan steps | `src/core/sequence.ts` | Tree of steps and sub-assemblies. |
| 7b. Show the build | `src/ui/timelapse.ts` | Camera path, falling pieces and a video file. |
| 7c. Paint bricks | `src/core/recolour.ts` | New piece colours with the same layout. |
| 7d. Compare | `src/ui/profiles.ts`, `comparison.ts` | Aligned orthographic profiles, differences, scores and pinned layouts. |
| 8. Export | `src/core/exports.ts`, `src/ui/book.ts` | Parts lists, LDraw file, PDF. |

`src/core/generate.ts` joins the stages. It also searches for the size that meets the piece target or the cost ceiling.

## From source surface to cells

- `SurfaceField` samples up to three times per stud on each horizontal axis and once per plate vertically.
- Vertical rays count signed crossings separately for each body. The union of the resulting intervals gives the solid coverage. A reversed body cannot cancel another body. Explicit surface bodies and unbalanced rays contribute no solid intervals.
- The exterior flood reaches all six sides, including the underside. It treats enclosed spaces as solid. A recess can remain open from below. Small openings may close at the chosen grid resolution.
- Thin wall and pinhole repairs use nearby surface coverage. Hollowing preserves the bottom skin.
- `SceneGeometry.detail` stores normal, preserve, simplify or keep-opening choices on source triangles. `voxelize.ts` makes an incident-cell mask before repairs. A marked air cell blocks new supports. A protected solid cell survives hollowing. The mask follows cropping and padding. A marked island can remain disconnected if all routes are blocked.
- For multicolored CAD, `trim.ts` traces narrow runs in side projections with up to four samples per plate. A continuous band with material on both sides gets an extra vote for its center color. This changes color assignment only. It never fills air.
- Only visible surfaces give a cell its colour. A layer below another layer has no effect.
- The bottom and narrow gaps have less effect than the top and the sides.
- Repairs do not change the colour of a cell in plain view.

## Rules that keep the model buildable

- A normal connection needs a stud and a compatible underside at the same level. Mere side contact does not count. Explicit mounted parts follow a host link. A recessed bow can engage a plate one level higher at its rear.
- With automatic bases enabled, substantial disconnected regions on the ground can share a base. The engine tries short bridges for other nearby bodies and reports any omissions.
- The engine tries to connect separate regions by rebuilding small areas. It changes bricks to plates first. It attempts another layout before accepting an omitted detail. Unresolved connections appear in the report.
- After reducing piece count, the engine tries local changes around high-load joints on static builds. It accepts fewer flagged joints only if the model stays connected and its stability score holds or improves. Alternative layouts prioritize connectivity and keeping the original details.
- A hollow ceiling closes by 2 studs per brick layer, so each brick rests on the layer below.
- A piece that hangs in the air goes into a sub-assembly with the piece that holds it.
- Side tiles use brick 22885. Five plates of height equal two studs, so a 2 x 2 tile fits exactly. Each sixth plate ties the wall together.

[Parts and fit](parts.md) lists the supported designs and matching rules. `test/check_build.ts` checks the assembled model independently. `test/wheel_clearance.ts` checks the full insertion path, offsets, ground contact and axle engagement using a separate dimension table.

## Wheel and lid assemblies

- Wheel detection uses pairs of near-round bodies, symmetry and CAD labels. The chassis is sampled without the accepted wheel bodies. Each bearing reserves a stopped axle pocket and a plate above it. The planner clears the swept tire volume out to the side, including clearance above adjacent studs. If a protected feature blocks it, the planner returns to the full source.
- The hardware uses the bearing's logical cell and a separate metric center. `wheel_parts.ts` supplies the offsets used for the envelope, preview, balance, and LDraw. The step planner installs the bearing and stopped axle together, then adds the assembled rim and tire from the side.
- For a horizontal lid, both surfaces share one scale and one seating plane. The body stops at a tiled rim with four exposed studs. The cover starts above that plane. The planner checks each half alone as well as the full graph, so the cover cannot conceal a disconnected wall.
- When only the lid or only its body is requested, generation still uses the complete source and then extracts the selected half. `isolate_section` renumbers mounts, compacts the result, and rebuilds the parts list, sequence and stability report. If seating fails, the app warns about independent sizing.

## Build envelope and large models

- `envelope_mm` in `src/core/types.ts` limits each axis to 96 inches. The grid allows 304 studs.
- `PieceGroups` in `connect.ts` updates the groups near a change only. A full search of a large model would be too slow.
- Collision tests skip pieces that are in distant blocks of 32 mm.
- Machines above 24 inches are rigid. One friction pin cannot carry the parts of a larger machine.
- Steps of very large builds hold more pieces, so that the book stays usable.
- A PDF book holds up to 3,000 steps.

## Screen flow

- Changing normal settings marks the current build as out of date. Generate and the comparison shortcuts start a worker. Cancel stops the worker. Opening a saved build regenerates its layout.
- A comparison pin keeps a snapshot in memory until another source is opened. Each profile uses the same orthographic direction and normalizes the longest dimension. The outline score uses intersection over union. Color agreement is evaluated over the overlap. Both are view-specific.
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
- The six CAD examples in `src/examples/` contain compressed tessellation, body and face ranges, colours and available solid flags. The website loads each on demand. The offline file embeds all of them. The Jet Ski retains the internal key `waverunner`.
- Make an example file with `node tools/make_example.mjs <input.step or input.stl> <output.bin>`.
- Set the orientation and initial piece target in `example_settings` in `src/input/load_example.ts`. Add the import to `model_examples` in `src/ui/main.ts` and its button to `index.html`. Optional example palettes apply only to uncolored examples.

## Locks and color swaps

- The engine corrects the source size until each locked dimension is exact. The base and the tile layer count too.
- The grid sets the steps: 8 mm for width and depth, 3.2 mm for height.
- A color swap changes the cells before the layout, so each piece exists in its new color.
- A joint part without the chosen color uses black, white or gray.

## STEP files

- A fresh worker handles each import. Cancelling terminates the reader and releases its WebAssembly heap. Open CASCADE tessellates general geometry. The importer keeps face ranges and instance and face colours, converting linear RGB to sRGB.
- `planar_step.ts` can extract dense, untransformed millimetre solids made entirely from planes and straight edges. It triangulates loops with holes, preserves shared vertices and checks the closed boundary. Unsupported bodies stay with Open CASCADE. Ambiguous references, assembly transforms or failed checks route the input back to the general reader.
- `step_text.ts` supplies names, solid or surface classification and missing colours where a body can be identified. A second pass with tagged colours can disambiguate similar bodies. Tagged reads supply metadata only.
- `body_ids` identify individual bodies for joints and volume filling. The UI assigns `part_ids` to whole bodies for removal. A separate appearance index allows material selection without splitting the body. The worker receives the oriented geometry with the original face IDs.
- `face_ids` come from the CAD triangle ranges. Older packed examples lack these ranges, so the reader infers face groups from shared vertex indices.
- Opaque RGB matching uses OKLab with a neutral-colour guard. Explicit glass names can use transparent elements in the full palette. A named single-material pane has priority over a backing wall. On a multicolour body the glass and trim compete on exposed area.

## Paint

- `SceneGeometry.paint` holds one catalog colour per triangle. The value -1 keeps the colour of the file.
- `FaceFinder` uses CAD face IDs for single faces when available. Connected surfaces and mesh faces use welded edges, an angle threshold and appearance boundaries.
- Plane matching checks normals and point offsets. Colour matching compares paint or the vertex and texture colours at triangle centres in OKLab. Both modes can be limited to the clicked body.
- Repeated-shape matching compares area, radius and integrated surface moments around the centroid. These are invariant to rigid rotation and reflection. It is a selection aid and can return similar shapes.
- A painted face receives extra weight in shared cells. Small areas can still lose the vote.
- A reduced palette always keeps the painted colours.
- Paint on finished bricks does not change the layout. A brick changes only if its part exists in that colour.
- `recolour.ts` replays edits against stable placement keys. Unmatched edits are reported. Changing transparency recreates the relevant rendering batches.

## Projects and collections

- `src/input/project.ts` writes a versioned compressed manifest and typed arrays to `.foe`. It validates size, integrity, geometry, array lengths, selection and part IDs on load. Derived parts lists, material indices and render buffers are rebuilt. Projects include geometry and inventory. The app does not upload them.
- `inventory.ts` reads CSV, TSV and BrickLink XML and reconciles exact part and color quantities. Each unit is consumed once. The stock optimizer reserves exact matches first. It can split a missing rectangle into shorter parts or use plates to replace a brick. It rechecks support, cost and the two halves of a lift-off design. It skips custom moving assemblies and keeps original mounting IDs.
- `tools/build_offline.mjs` uses Vite to inline both workers, WebAssembly, assets and export libraries. It checks that no import or external asset remains. The standalone HTML omits web fonts.
- After `npm run build`, `npm run test:browser` uses a local Chrome installation to exercise the production website and file-based build. The Pages workflow runs both the engine suite and these checks before publishing.

## Known limits

- One friction pin holds about 15 newton millimetres. This value is an estimate, and no test supports it.
- A long robot arm can sink because of this limit. The notes give the positions that should hold.
- A load on a joint grows quickly with size. Keep a moving robot small.
- The slide has no stop at its ends.
- The app cannot read SOLIDWORKS files. Save them as STEP files.

- One picture gives a mosaic, a relief or a flat standing figure. It does not give a full 3D figure.
- OBJ files load without their MTL colours. Use GLB for colour.
- Compressed GLB files (Draco, Meshopt, KTX2) do not load.
- The catalog has 88 designs and 53 colors. The fitted parts and motion models are simplified. Pneumatics, magnets, steering linkages and suspension assemblies need manual design.
- Costs come from a formula in `catalog.ts`. Check actual listings before buying.
- Stability uses 1 newton per stud as a rule of thumb. No physical test supports this value.
- The Pick a Brick file uses the columns `elementId,quantity`. No upload has confirmed this format yet.

## Refresh the part data

1. Download `rb.db.xz` from <https://github.com/ojuuji/rb.db/releases>.
2. Extract the file.
3. Run `python3 -I tools/build_catalog.py rb.db src/core/catalog_data.json`.
4. Run `npm test`.
