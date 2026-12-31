"""Build src/core/catalog_data.json from the Rebrickable database.

Download rb.db first (see docs/architecture.md).
Run: python3 -I tools/build_catalog.py <path to rb.db> <output json>
"""
import json
import sqlite3
import sys

# (rebrickable part, kind, long side in studs, short side in studs, height in plates)
PARTS = [
    ("3005", "brick", 1, 1, 3), ("3004", "brick", 2, 1, 3), ("3622", "brick", 3, 1, 3),
    ("3010", "brick", 4, 1, 3), ("3009", "brick", 6, 1, 3), ("3008", "brick", 8, 1, 3),
    ("3003", "brick", 2, 2, 3), ("3002", "brick", 3, 2, 3), ("3001", "brick", 4, 2, 3),
    ("2456", "brick", 6, 2, 3), ("3007", "brick", 8, 2, 3),
    ("3024", "plate", 1, 1, 1), ("3023", "plate", 2, 1, 1), ("3623", "plate", 3, 1, 1),
    ("3710", "plate", 4, 1, 1), ("3666", "plate", 6, 1, 1), ("3460", "plate", 8, 1, 1),
    ("3022", "plate", 2, 2, 1), ("3021", "plate", 3, 2, 1), ("3020", "plate", 4, 2, 1),
    ("3795", "plate", 6, 2, 1), ("3034", "plate", 8, 2, 1), ("3031", "plate", 4, 4, 1),
    ("3032", "plate", 6, 4, 1), ("3035", "plate", 8, 4, 1), ("3958", "plate", 6, 6, 1),
    ("3036", "plate", 8, 6, 1),
    ("3070b", "tile", 1, 1, 1), ("3069b", "tile", 2, 1, 1), ("63864", "tile", 3, 1, 1),
    ("2431", "tile", 4, 1, 1), ("6636", "tile", 6, 1, 1), ("4162", "tile", 8, 1, 1),
    ("3068b", "tile", 2, 2, 1), ("26603", "tile", 3, 2, 1), ("87079", "tile", 4, 2, 1),
    # Slopes: first number is the width across the slope, second is the run.
    ("3040b", "slope", 1, 2, 3), ("3039", "slope", 2, 2, 3), ("3038", "slope", 3, 2, 3),
    ("3037", "slope", 4, 2, 3),
    ("3665", "inverted_slope", 1, 2, 3), ("3660", "inverted_slope", 2, 2, 3),
    ("54200", "cheese_slope", 1, 1, 2), ("85984", "cheese_slope", 2, 1, 2),
    ("22885", "side_stud_brick", 2, 1, 5),
    # Joint parts. The sizes are the space that the part takes when its axis lies along the first side.
    ("3700", "pin_brick", 2, 1, 3), ("3709", "holed_plate", 4, 2, 1), ("3941", "round_brick", 2, 2, 3),
    ("3680", "turntable_base", 2, 2, 1), ("3679", "turntable_top", 2, 2, 1),
    ("2780", "pin", 2, 2, 3), ("3713", "bush", 2, 2, 3),
    ("3707", "axle", 2, 2, 20), ("3737", "axle", 2, 2, 25), ("3708", "axle", 2, 2, 30),
]
# The order of the original records is part of the saved project format.
SPECIAL = [
    # For bows and glazing the first dimension is across the curve.
    ("11477", "bow", 1, 2, 2), ("15068", "bow", 2, 2, 2),
    ("3062b", "round", 1, 1, 3), ("6141", "round", 1, 1, 1), ("35480", "round", 2, 1, 1),
    ("4032a", "round", 2, 2, 1), ("98138", "round_tile", 1, 1, 1), ("14769", "round_tile", 2, 2, 1),
    ("59900", "cone", 1, 1, 3), ("2412b", "grille", 2, 1, 1),
    ("2420", "corner", 2, 2, 1), ("26601", "wedge", 2, 2, 1),
    ("3823", "windscreen", 4, 2, 6), ("60592", "window", 2, 1, 6),
    ("4865b", "panel", 2, 1, 3), ("87552", "panel", 2, 1, 6),
    ("4490", "arch", 3, 1, 3),
    # Each hardware part shares its bearing brick's anchor. Precise mm
    # dimensions and the matching pairs are in wheels.ts.
    ("18976", "wheel", 2, 1, 3), ("56904", "wheel", 2, 1, 3), ("56145", "wheel", 2, 1, 3),
    ("92402", "tyre", 2, 1, 3), ("56898", "tyre", 2, 1, 3), ("55976", "tyre", 2, 1, 3),
    ("24316", "wheel_axle", 2, 1, 3), ("87083", "wheel_axle", 2, 1, 3),
    ("32123b", "wheel_bush", 2, 1, 3),
    ("18977", "tyre", 2, 1, 3), ("32019", "tyre", 2, 1, 3),
    ("86652", "wheel", 2, 1, 3), ("44771", "tyre", 2, 1, 3),
    ("56907", "tyre", 2, 1, 3), ("49294", "wheel", 2, 1, 3),
    ("15462", "wheel_axle", 2, 1, 3),
]
JOINT_KINDS = {"pin_brick", "holed_plate", "round_brick", "turntable_base", "turntable_top", "pin", "bush", "axle"}
COLOUR_ORDER = [0,15,71,72,4,14,70,1,19,2,25,28,272,27,320,84,322,191,10,484,308,288,3,78,29,85,321,378,5,26,226,73,30,323,212,379,326,31,1050,92,158,1136,1062,1089,1147]
TRANSPARENT = [47, 41, 36, 182, 46, 33, 40, 1095]
EXCLUDED_COLOUR_WORDS = ("Chrome", "Metallic", "Pearl", "Flat Silver", "Glow", "Speckle", "Glitter", "Modulex", "[")
MIN_LAST_YEAR = 2020
# These names work in old and new LDraw libraries. New libraries redirect them to the latest mould.
LDRAW_NAMES = {"3023": "3023", "3665": "3665", "3660": "3660"}


def main(database_path: str, output_path: str) -> None:
    database = sqlite3.connect(database_path)
    part_ids = [part[0] for part in PARTS + SPECIAL]
    marks = ",".join("?" * len(part_ids))
    usage = {}
    for part, colour, sets, last_year in database.execute(
        f"""SELECT part_num, color_id, count(DISTINCT set_num), max(year)
            FROM inventory_parts
            JOIN inventories ON inventories.id = inventory_id
            JOIN sets USING (set_num)
            WHERE part_num IN ({marks}) AND NOT is_spare GROUP BY 1, 2""", part_ids):
        usage.setdefault(part, {})[colour] = (sets, last_year)
    elements = {}
    for element, part, colour in database.execute(
        f"SELECT max(element_id), part_num, color_id FROM elements WHERE part_num IN ({marks}) GROUP BY 2, 3", part_ids):
        elements[(part, colour)] = element

    def external(table: str, key: str, value, system: str):
        row = database.execute(
            f"SELECT ext_id FROM {table} WHERE {key} = ? AND ext_system = ? AND is_export_id = 1", (value, system)).fetchone()
        return row[0] if row else None

    # Joint parts come in few colours, so they do not decide which colours the catalog has.
    palette_parts = [part[0] for part in PARTS if part[1] not in JOINT_KINDS]
    colours = []
    for colour in COLOUR_ORDER + TRANSPARENT:
        name, rgb = database.execute("SELECT name, rgb FROM colors WHERE id=?", (colour,)).fetchone()
        # The source snapshot repeats Trans-Brown's 635F52 on modern Trans-Black.
        # Use the LDraw 10375 preview value so the two are distinguishable.
        # https://library.ldraw.org/documentation/quick-reference-guides/colour-definition-reference
        if colour == 1095:
            rgb = "212121"
        if any(word in name for word in EXCLUDED_COLOUR_WORDS):
            continue
        current = {part for part in palette_parts if usage.get(part, {}).get(colour, (0, 0))[1] >= MIN_LAST_YEAR}
        if not {"3024", "3023"} <= current:
            raise ValueError(f"Missing basic plates for {name}")
        colours.append({"rebrickable": colour, "name": name, "rgb": rgb,
                        "bricklink": external("color_mappings", "id", colour, "BL"),
                        "ldraw": external("color_mappings", "id", colour, "LD")})
    parts = []
    for part, kind, length, width, height in PARTS + SPECIAL:
        name = database.execute("SELECT name FROM parts WHERE part_num = ?", (part,)).fetchone()[0]
        # One entry per colour: [colour index, element id or 0, number of sets].
        available = []
        for index, colour in enumerate(colours):
            sets, last_year = usage.get(part, {}).get(colour["rebrickable"], (0, 0))
            if last_year >= MIN_LAST_YEAR or ((part, kind, length, width, height) in SPECIAL and sets > 0 and last_year >= 2010):
                available.append([index, elements.get((part, colour["rebrickable"]), 0), sets])
        parts.append({"rebrickable": part, "bricklink": external("part_mappings", "part_num", part, "BL"),
                      "ldraw": LDRAW_NAMES.get(part) or external("part_mappings", "part_num", part, "LD"), "name": name, "kind": kind,
                      "length": length, "width": width, "height": height, "available": available})
    stamp = database.execute("SELECT value FROM rb_db_lov WHERE key = 'data_timestamp'").fetchone()[0]
    with open(output_path, "w") as output:
        json.dump({"source": "Rebrickable via rb.db", "timestamp": int(stamp), "colours": colours, "parts": parts},
                  output, separators=(",", ":"))
    print(len(colours), "colours,", len(parts), "parts")
    for item in parts:
        if not item["available"] or not item["bricklink"] or not item["ldraw"]:
            print("Check mappings", item["rebrickable"], item["bricklink"], item["ldraw"], len(item["available"]))
    for colour_index, colour in enumerate(colours):
        print(colour["name"], sum(any(entry[0] == colour_index for entry in part["available"]) for part in parts),
              sum(any(entry[0] == colour_index and entry[2] >= 40 for entry in part["available"]) for part in parts), colour["bricklink"], colour["ldraw"])


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
