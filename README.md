![Figure-out-erato machine turning a toy duck into a brick duck](docs/images/banner.svg)

# Figure-out-erato

Turn a picture or a 3D model into a LEGO-compatible build. Inspect the pieces, compare the result with the original, then download instructions, parts lists, a Studio-compatible LDraw file or a timelapse.

[Open the app](https://thaaatcolin.github.io/Lego-Figure-out-erator/) · [Download the offline edition](https://thaaatcolin.github.io/Lego-Figure-out-erator/Figure-out-erato.html)

Your models and collections stay in your browser. To work without a connection, select **Download the offline app** near the bottom of the controls, save the HTML file and open it in a current desktop browser. It includes the examples, STEP reader and exporters. The optional catalog links need internet access.

![Cybertruck with four tires, wheel rims, side glazing, window pillars and a white light bar](docs/images/cybertruck.png)

## Try a model

1. Open a PNG, JPG, WebP, STL, OBJ, GLB or STEP file, or pick one of the examples.
2. Check the **Up axis** and rotate the source if needed. For a picture choose **Mosaic**, **Relief** or **Standing**.
3. Under **Size and budget**, set a piece target, cost ceiling or outside dimensions. The imported examples start with their own detail target until you choose a target yourself.
4. Choose **Generate the model**. Review the notes under the model. After an edit, select **Generate again**.

| Example | What to look for |
|---|---|
| Duck, House, Heart | Try a color change, a building technique or an image mosaic. |
| Cybertruck | Smoked glazing, trim, headlamps and four tires on stopped Technic axles. |
| Airstream | Tandem wheels, wraparound glazing and the curved roof. |
| Greenmade 27G box | A black tub and a separate yellow lid. This uncolored model has a suggested palette. |
| Coleman cooler | The revised STEP model with three solids and one surface body. |
| Jet Ski | The revised STEP model with 22 solids. It uses the original single pale color. |
| Cobot | Nine solids with white and green finishes. The automatic base supports the arm. |

The working grid is one stud wide and one plate high (8 × 8 × 3.2 mm). Very small features may disappear or occupy a full cell. Increase the target for more detail. **Lock** keeps a dimension on the build grid. Clear **Keep proportions** to let other dimensions change. The limit is 96 inches on each axis. Large builds can use more than 1 GB of memory.

## Use the phone layout

**Files**, **Edit**, **Settings** and **Generate** stay within reach at the bottom. In portrait, swipe up on the panel title or use the arrow to expand it. Swipe down or tap **×** to close it. Turn the phone sideways for a panel beside the model.

- Drag to turn the model and pinch to zoom. Tap the framing icon to fit the model again.
- Tap a surface to open its colors. The material name opens the list for that body. Choose **Detail** to preserve a feature or opening. **Edit → Components** opens the body list and grouping tools.
- Tap the target beside the information button to change the size or budget. Open **Settings** for the parts library, colors, structure, joints and inventory.
- After generation, switch views along the top. Tap the piece count to read build notes. **Export** saves the project, instructions or parts files. **Video** has its own save button.

## Edit bodies, materials and faces

In **Source**, **Material** is the default. Click the surface you want, then choose a color from **All**, **Neutral**, **Warm**, **Cool** or **Transparent**. On a multi-material solid you can toggle individual materials in the list. Selecting a component in the sidebar picks its largest material by surface area. For the truck, choose **Stainless Steel** to leave the glass and black trim alone.

- **Body** paints all materials on the selected body.
- **Faces** can follow a STEP face, a connected surface, a plane, a repeated or mirrored shape, or a similar color. Adjust the angle or color tolerance, and restrict matching to the clicked body if needed. Inspect the orange highlight before applying changes.
- **Preserve detail** gives a selected region extra priority. **Keep opening** also protects neighboring empty cells. Apply it to the boundary of the opening. **Simplify** reduces small protrusions. Use **Normal detail** to undo the setting for a selection.
- In **Components**, choose **Select matches** to extend a selection to similarly shaped bodies. Use **Rename and group** to rename a component, create a group from a selection, or choose a destination and **Move selection**. Grouping organizes the list. It keeps each body's geometry and materials intact.
- **Remove** excludes whole bodies from generation. Use **Restore** or **Restore all** to bring them back.

| 1. Select Stainless Steel in Material mode | 2. Choose a red swatch |
|---|---|
| ![Only the truck’s steel panels are highlighted in orange.](docs/images/material-selection.png) | ![After painting, the windows, trim, tires and lights retain their own colors.](docs/images/materials.png) |

To recolor individual pieces, select them in **Brick model** and choose a color. Only available part and color combinations are applied. Rebuilding reapplies edits where the same part still occupies the same position and orientation. For wider changes, use **Colors in this build**.

Choose **Save project** to write a local `.foe` file. **Open project** restores the editable geometry or image, selections, paint, detail settings, groups, removed components, joints, build settings and inventory. A previously generated build is regenerated. The file contains the source geometry, so share it only with people who should have it.

You can move a project between the website and the offline edition. Drag its `.foe` file into the other app to open it. The source travels with the project, even when the receiving app has a different set of examples.

## Use specialized parts

Open **Pieces → Browse parts library**. Search the 88 supported designs by name or number, inspect available colors, open their BrickLink or Rebrickable pages and record quantities you own.

- **Full library** can use curved slopes, plates with a cut corner, round parts, cones, tiles, grilles, arches, panels, window frames and windscreens. Shape, support, clearance and color availability determine which designs fit. Use **Bricks only** for a coarser layout.
- **Fit wheels, tires and axles** looks for matched pairs near the ground. Choose a preferred tire or leave sizing automatic. Each supported assembly has a compatible rim, stopped axle, Technic bearing and any required spacer. If nothing fits safely within the grid, the source shape is used and a note explains why.
- **Build lift-off lids separately** recognizes a named cover above a matching body. You can also choose **Lift-off lid** under **Rename and group**. Keep plates enabled and moving joints off. When enough space is available the lid rests on a tiled rim with four exposed studs. Test it with **Open** or the **Lift lid** slider. Remove the lid or all the lower bodies in the source to generate one half at the same assembled scale.
- For a moving model with separate bodies, use **Moving parts → Add a joint**, choose a hinge, turntable, lift or slide, and select the moving bodies. Check the travel sliders and warnings. Wheel fitting and lift-off lid fitting work on static builds.

![The Greenmade lid raised above its open tub](docs/images/lift-off-lid.png)

## Compare builds and use your collection

**Compare** aligns the source and build from the same direction. Try **Slider**, **Side by side** and **Differences**. Outline measures projected overlap. Color measures agreement in the overlapping area. Check several directions. These are visual comparisons, and do not measure physical fit.

**Pin this build** keeps a version available while you change settings. **Fewer pieces** and **More detail** pin automatically when the piece target is unlocked. Compare piece count, estimated cost, build dimensions, generation time and stability. **Restore pinned build** swaps versions. Pins last until another source opens.

In **My parts**, edit the collection directly or import a Rebrickable CSV, BrickLink inventory or wanted-list XML, Pick a Brick CSV, or this app's `parts-list.csv`. Use quantities you own. Each import replaces your previous list. **Prefer parts I own when generating** tries alternative layouts and same-color substitutions while checking support and limits. **Parts list** shows how many pieces you own, how many are used and what remains to buy.

## Build and export

1. In **Build steps**, move the slider and choose **Whole build** to see the model so far. Where a repair or weak connection is listed, choose **Find in build steps** to inspect it. Use **Try another layout** to change the brick arrangement.
2. In **Timelapse**, choose the duration and camera motion. **Save video** writes an MP4 or WebM when the browser supports encoding.
3. Use **Save instructions (PDF)** for the step-by-step book and **Save parts files (ZIP)** for the model and shopping lists.

| ZIP file | Use |
|---|---|
| `*.ldr` | BrickLink Studio or LeoCAD, with subassemblies |
| `bricklink-wanted-list.xml` | BrickLink wanted list |
| `rebrickable-parts.csv` | Rebrickable inventory |
| `pick-a-brick.csv` | LEGO element IDs and quantities where available |
| `parts-list.csv` | Full list with color, quantity and estimated cost |
| `to-buy/` | Shopping lists after subtracting matching inventory |

**Before buying parts**, review the notes, attachment points, assembly order and exported file. Strength, balance and costs are estimates. Part availability reflects a catalog snapshot. The model uses simplified part shapes. Real fit, wheel rotation, clutch force, stability and third-party uploads need independent verification.

## Develop and publish

Use Node.js 22.12 or later and run `npm ci`. See [Architecture](docs/architecture.md) for engine details and [Parts and fit](docs/parts.md) for the supported hardware.

| Command | Result |
|---|---|
| `npm run dev` | Start a local development server |
| `npm test` | Check geometry, layouts, exports, edits and examples |
| `npm run build` | Type-check and build the website and standalone HTML in `dist/` |
| `npm run test:browser` | Exercise the website and offline file in installed Google Chrome, including touch gestures and changes in screen orientation |

[The GitHub Actions workflow](.github/workflows/pages.yml) checks pull requests. A successful push to `main` also publishes `dist/` to GitHub Pages. Set **Settings → Pages → Source** to **GitHub Actions**.

## Credits

- Part, color and element data from [Rebrickable](https://rebrickable.com/) through [rb.db](https://github.com/ojuuji/rb.db). The [BrickLink catalog](https://www.bricklink.com/catalogTree.asp?itemType=P) and [LDraw library](https://library.ldraw.org/) provide compatibility and placement references.
- STEP reader by occt-import-js (LGPL-2.1). Video writer by Mediabunny (MPL-2.0). The 3D view uses three.js and the PDF writer uses jsPDF (MIT).
- The original banner uses Rubik (SIL Open Font License).

Product names in the examples belong to their owners, who do not sponsor or endorse this app.

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this app.
