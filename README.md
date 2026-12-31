![Figure-out-erato: a machine turns a smooth toy duck into a duck made of bricks](docs/images/banner.svg)

# Figure-out-erato

Figure-out-erato converts a picture or a 3D model into a brick model that a person can build.
The output is a 3D view, a parts list, an instruction book and a timelapse video.

**Open the app:** <https://thaaatcolin.github.io/Lego-Figure-out-erator/>

The app runs fully in your browser. Your files stay on your computer.

## Before you buy parts

- The costs are rough estimates, not market prices.
- The BrickLink, Pick a Brick and Studio files are not tested on those services.

## Start the app on your computer

1. Install Node.js 22 or later.
2. Run `npm install`.
3. Run `npm run dev`.
4. Open the address that the terminal shows.

## Commands

| Command | Result |
|---|---|
| `npm run dev` | Starts the local app. |
| `npm test` | Runs all build checks (~1 minute). |
| `npm run build` | Writes the web app to `dist/`. |

## Make a brick model

1. Open a file or an example. The **Source** view shows it.
2. Remove the components that you do not want.
3. Set the size, the colors and the other parameters.
4. Select **Generate the model**.
5. After a later change, select **Generate again**.

Eight examples are included: Duck, House, Heart, Cybertruck, Airstream, Waverunner, Coleman cooler and Greenmade 27G box.

The five imported examples start at 1,000 to 2,720 pieces for detail when you use the default piece target. Enter your own target under **Size and budget** to override it. The Waverunner and Greenmade files contain no colors. Turn off **Use suggested example colors** to choose a single brick color for either one.

The app fits the shape to a grid one stud wide and one plate high. Increase the target if small features disappear. The automatic base can hold separate bodies that stand on the same surface. Check the notes below the model for added supports, omitted pieces and stability estimates before ordering parts.

| Source | Brick model |
|---|---|
| ![The Source view with the duck example before generation](docs/images/source.png) | ![The duck as a brick model](docs/images/brick-model.png) |

## Remove a component

1. Open the **Source** view.
2. Select a component in the picture or in the list.
3. Select **Remove**. Select **Restore** to bring a component back.

Each imported body stays together even if it has several colors. For files without body information, the app finds separate components where surfaces do not touch. To change just the glass or trim on a body, select faces under **Paint the source**.

![The house example with its chimney selected in the component list](docs/images/components.png)

## Choose colors before the build

1. Open the **Source** view.
2. Find **Paint the source**.
3. Choose **Components** or **Faces**.
4. Click one or more of them in the picture.
5. Select a color.

In **Faces**, choose how a click extends the selection.

- **One face** follows a STEP face when available. For meshes, adjust the edge angle to separate nearby faces.
- **Connected surface** follows neighboring patches until a sharp edge, body boundary or change of source appearance.
- **Same plane** selects flat areas on the same plane, even across a gap.
- **Same or similar color** selects faces by color. Set the tolerance to zero for an exact color match.

For plane or color matches, check **Only within the clicked body** to leave the other bodies alone.

![The house source with a green roof face and an orange selected wall](docs/images/paint-source.png)

## Change the color of single bricks

1. Open the **Brick model** view.
2. Click one or more bricks.
3. Select a color. The parts list and the instructions follow at once.

A new build does not keep these colors.

![White wall bricks of the house painted blue](docs/images/paint-bricks.png)

## Show the build

1. Open the **Build steps** view.
2. Select **Whole build** to see all pieces that are in place at that step.
3. Move the slider to another step.
4. Open the **Timelapse** view to play the assembly.
5. Select **Save video** to write an MP4 or WebM file.

| Build steps | Timelapse |
|---|---|
| ![One step with its parts and the whole build](docs/images/build-steps.png) | ![The timelapse player near the end of the duck build](docs/images/timelapse.png) |

## Build envelope

A model can be up to 96 x 96 x 96 inches (2,438 mm). A build of that size has about 60,000 to 200,000 pieces.
The app needs ~1 to 4 minutes for it. It can use more than 1 GB of memory.

## Lock a dimension

1. Open a file or an example.
2. Select **Lock** beside a dimension. The app keeps the current size.
3. Type another value to change the locked size.
4. Clear **Keep proportions** to let the other dimensions follow the piece target.

![The house with its width locked](docs/images/locked-dimension.png)

## Change the colors of a build

1. Find **Colors in this build** in the Colors section.
2. Select a color.
3. Select its replacement. The parts list and the instructions follow.

![The house with a blue roof in place of the red roof](docs/images/changed-color.png)

## Make a model move

1. Open a STEP, GLB or OBJ file with two or more bodies.
2. Select **Add a joint** in the Moving parts section.
3. Choose the joint type and its axis.
4. Select the parts that move.
5. Use the sliders beside the model to test the travel.

The picture shows a windmill file with one hinge. This file is not one of the examples.

![A brick windmill with a slider that turns its blades](docs/images/moving-parts.png)

## Outputs

| File | Use |
|---|---|
| `*-instructions.pdf` | Instruction book with parts per step. |
| `bricklink-wanted-list.xml` | Paste into the BrickLink wanted list upload. |
| `rebrickable-parts.csv` | Import as a Rebrickable part list. |
| `pick-a-brick.csv` | Upload to LEGO Pick a Brick. |
| `parts-list.csv` | Open in a spreadsheet. |
| `*-timelapse.mp4` or `.webm` | Video of the assembly. |
| `*.ldr` | Open in BrickLink Studio or LeoCAD. |

| Parts list | Instruction book |
|---|---|
| ![The Parts list view with part numbers, colors, quantities and estimated costs](docs/images/parts-list.png) | ![The cover and one page of the instruction book](docs/images/instructions.png) |

Read `docs/architecture.md` before you change the engine.

## Publish the website

Each push to `main` tests the app, builds it and publishes it to GitHub Pages.
The file `.github/workflows/pages.yml` controls this.

1. Open **Settings > Pages** in the repository.
2. Set **Source** to **GitHub Actions**. Do this one time only.

## Credits

- Part, color and element data: Rebrickable, through <https://github.com/ojuuji/rb.db>.
- STEP reader: occt-import-js (LGPL-2.1 license).
- Video writer: Mediabunny (MPL-2.0 license).
- 3D view: three.js. PDF writer: jsPDF. Both use the MIT license.
- Banner: original artwork. Its letters use the Rubik font (SIL Open Font License).

Product names in the examples belong to their owners, who do not sponsor or endorse this app.

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this app.
