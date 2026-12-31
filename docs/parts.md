# Parts and fit

The offline catalog includes 88 part designs and 53 colors. **Browse parts library** shows the supported combinations from the catalog snapshot. It links each design to its BrickLink and Rebrickable listings. These sites sometimes use different identifiers. The exported list for each site uses that site's identifiers.

## Wheels

The generator looks for pairs of round bodies on the same horizontal axis near the ground. It uses CAD names when available and also checks proportions, position and repetition. Select **Fit wheels, tires and axles** and leave **Preferred tire** on automatic for the closest size that fits. Narrow wheelbases, missing bodies, a forced base, custom joints or protected geometry can prevent a match. A single fused mesh may have no separately identifiable wheels.

The tire and rim links below open the compatibility listings. The stopped axle and half bush are choices made by this app for a one-stud-wide [3700 bearing](https://library.ldraw.org/library/official/parts/3700.dat).

| Tire size, mm | Tire | Rim | Stopped axle | Half bush |
|---|---|---|---|---|
| 24 × 12 | [18977](https://www.bricklink.com/v2/catalog/catalogitem.page?P=18977) | [18976](https://www.bricklink.com/v2/catalog/catalogitem.page?P=18976) | 24316, 3L | 32123b |
| 30.4 × 14 | [92402](https://www.bricklink.com/v2/catalog/catalogitem.page?P=92402) | [18976](https://www.bricklink.com/v2/catalog/catalogitem.page?P=18976) | 24316, 3L | 32123b |
| 43.2 × 14 | [56898](https://www.bricklink.com/v2/catalog/catalogitem.page?P=56898) | [56904](https://www.bricklink.com/v2/catalog/catalogitem.page?P=56904) | 24316, 3L | — |
| 56 × 26 | [55976](https://www.bricklink.com/v2/catalog/catalogitem.page?P=55976) | [56145](https://www.bricklink.com/v2/catalog/catalogitem.page?P=56145) | 87083, 4L | — |
| 62.4 × 20 | [32019](https://www.bricklink.com/v2/catalog/catalogitem.page?P=32019) | [86652](https://www.bricklink.com/v2/catalog/catalogitem.page?P=86652) | 24316, 3L | — |
| 68.8 × 36 | [44771](https://www.bricklink.com/v2/catalog/catalogitem.page?P=44771) | [49294](https://www.bricklink.com/v2/catalog/catalogitem.page?P=49294) | 15462, 5L | — |
| 81.6 × 36 | [x1825](https://www.bricklink.com/v2/catalog/catalogitem.page?P=x1825) (56907) | [49294](https://www.bricklink.com/v2/catalog/catalogitem.page?P=49294) | 15462, 5L | — |

1. Fit the optional half bush on the inboard side. Insert the axle from the inside before mounting the bearing in the chassis.
2. Assemble the tire and rim. Slide the wheel onto the axle from outside. Check the gap between the tire and body before pressing it farther in.
3. Test the wheel for free rotation. Verify a physical sample before buying a full set of parts.

The generator reserves a cylindrical sweep for each tire and a lateral insertion path. Tests check the bearing, spacer, axle engagement, wheel orientation, ground contact, adjacent studs and neighboring wheels. The preview uses simplified treads, spokes and axle profiles. Printed tolerances, axle friction, rubber deformation, weight-bearing capacity and real rolling performance have not been physically tested.

## Other fitted shapes

| Feature | Part designs | Placement rule |
|---|---|---|
| Curved edge | 11477, 15068 | Two-plate step with space for the recessed high end |
| Window or windscreen | 60592, 3823 | Bounded opening with sill and lintel, or supported transparent sloping surface |
| Wall or arch | 4865b, 87552, 4490 | Exposed thin wall, or short opening with support at both ends |
| Three-stud corner | 2420, 26601 | Three filled corners of a square with clearance at the missing corner |
| Cylindrical or rounded detail | 3062b, 6141, 35480, 4032a, 59900 | Exposed sides, source coverage and compatible attachment points |
| Smooth or vented finish | 98138, 14769, 2412b | Exposed top with no dependent stud connection |
| Moving parts | 3680, 3679, 3700, 2780, 3709, 3713 and supporting parts | User-selected joint with space for travel and mounting |

Transparent colors need explicit paint or a recognizable glazing material or body name. Dark trim retains its opaque color. The two dark transparency swatches use distinct [LDraw colors](https://library.ldraw.org/documentation/quick-reference-guides/colour-definition-reference).

## Removable lids

The planner builds the body and cover on a shared grid. A flat tiled seat and four plate studs replace the original interlocking lip. A two-plate web gives the cover room for overlapping seams. Nothing from the body crosses into the cover's layers. Check the open position with the **Lift lid** control. The generator tests both halves on their own and checks the assembled connections.

This is a straight lift-off design. It does not reproduce a molded seal, snap latch, hinge or watertight connection. At very small sizes the planner can fall back to a joined model. Check the notes and raise the piece count if needed.

## Catalog scope

The generator implements a curated set. A part needs a footprint, permitted connections, collision envelope, stock and color information, preview geometry, assembly sequence and export transform before automatic placement is useful.

[BrickLink](https://www.bricklink.com/catalogTree.asp?itemType=P) and [Rebrickable](https://rebrickable.com/parts/) also list additional families for custom builds. For example, [Technic beams](https://rebrickable.com/parts/technic-beams-special/), [steering and suspension](https://rebrickable.com/parts/technic-steering-suspension-and-engine/), [pneumatics](https://rebrickable.com/parts/pneumatics/) and [magnets](https://rebrickable.com/parts/magnets-and-holders/) require separate design decisions. The app does not automatically design those systems.
