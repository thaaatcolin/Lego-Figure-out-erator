/** Shared data model. Lengths are in millimetres unless a name says studs or plates. */

export const stud_pitch_mm = 8;
export const plate_height_mm = 3.2;
/** Largest size of a build on each axis: 96 inches. */
export const envelope_mm = 96 * 25.4;

export type PartKind = "brick" | "plate" | "tile" | "slope" | "inverted_slope" | "cheese_slope" | "side_stud_brick" | JointPartKind
  | "round" | "round_tile" | "cone" | "grille" | "corner" | "wedge" | "bow" | "arch" | "window" | "windscreen" | "panel"
  | "wheel" | "tyre" | "wheel_axle" | "wheel_bush";
/** Parts that make a moving joint. */
export type JointPartKind = "pin_brick" | "holed_plate" | "round_brick" | "turntable_base" | "turntable_top" | "pin" | "bush" | "axle";

/** Triangle soup in millimetres, Z up. This is the common format for every 3D importer. */
export interface SceneGeometry {
  /** Nine numbers per triangle. */
  positions: Float32Array;
  /** One sRGB colour (0..255) per triangle corner, nine numbers per triangle. */
  colours: Uint8Array;
  /** Six numbers per triangle, or an empty array when no texture exists. */
  uvs: Float32Array;
  /** Texture index per triangle. -1 means no texture. */
  texture_indices: Int16Array;
  textures: RasterImage[];
  has_colour: boolean;
  /** Body number per triangle. Only files with separate bodies have it. */
  body_ids?: Uint16Array;
  /** Name per body. Names can repeat. */
  body_names?: string[];
  /** STEP explicitly distinguishes filled solids from surface bodies. Undefined entries are inferred from the mesh. */
  body_solids?: (boolean | undefined)[];
  /** Explicit lift-off cover. The geometric fit is still checked after orientation. */
  lid_id?: number;
  /** Part number per triangle. A body with several appearances has one part for each of them. */
  part_ids?: Uint16Array;
  part_names?: string[];
  /** Appearance names from the file. The key is the colour as "red,green,blue". */
  colour_names?: Record<string, string>;
  /** Face number per triangle. Only CAD files have it. The numbers can have gaps. */
  face_ids?: Uint32Array;
  /** Catalog colour that a person chose per triangle. -1 keeps the colour of the file. */
  paint?: Int16Array;
  /** Temporary catalog matches for named CAD glazing. These have normal surface weight, below explicit paint. */
  glazing?: Int16Array;
  /** Single-material glass panels may share a cell with their solid backing. Indexed by CAD body. */
  glass_bodies?: Uint8Array;
  /** Per triangle. 0 follows normal sampling, 1 prioritizes detail, 2 simplifies, 3 protects a boundary around an opening. */
  detail?: Uint8Array;
}

export type JointKind = "turntable" | "hinge" | "slide" | "lift";
export type Axis = "x" | "y" | "z";

/** A request for a moving joint. The bodies in the list move together. */
export interface JointDefinition {
  name: string;
  kind: JointKind;
  /** The axis of rotation for turntables and hinges. The direction of travel for slides and lifts. */
  axis: Axis;
  /** Index of the joint that carries this one, or -1 for the fixed part of the model. */
  parent: number;
  bodies: number[];
  /** A point on the axis in source units. Leave a value out to let the app find it. */
  centre?: { x?: number; y?: number; z?: number };
}

export interface RasterImage {
  width: number;
  height: number;
  /** RGBA, four bytes per pixel. */
  data: Uint8ClampedArray;
}

export type ImageMode = "mosaic" | "relief" | "standing";

export type Source =
  | { type: "scene"; scene: SceneGeometry; section?: "tub" | "lid" }
  | { type: "image"; image: RasterImage };

export type SizingMode = "size" | "pieces" | "cost";
export type PieceStyle = "bricks" | "bricks_and_plates";
export type ColourMode = "full" | "common" | "reduced";

export interface DesignParameters {
  sizing: SizingMode;
  /** Bounding box limits. The model keeps its proportions and fits inside all three. */
  max_width_mm: number;
  max_depth_mm: number;
  max_height_mm: number;
  /** A locked dimension is exact. Its value is the one above. */
  lock_width: boolean;
  lock_depth: boolean;
  lock_height: boolean;
  /** When a dimension is locked, scale the others with it. Without this, the others change to meet the target. */
  keep_proportions: boolean;
  target_pieces: number;
  max_cost: number;

  piece_style: PieceStyle;
  use_slopes: boolean;
  use_tiles: boolean;
  use_side_studs: boolean;
  use_special: boolean;
  use_wheels: boolean;
  /** Rebrickable tire ID. Empty selects the closest size that clears the body. */
  preferred_tyre: string;
  removable_lids: boolean;
  use_inventory: boolean;
  /** Part, color and number on hand. */
  inventory: [number, number, number][];

  colour_mode: ColourMode;
  /** Used only when colour_mode is "reduced". */
  colour_count: number;
  /** Catalog colour index for sources that have no colour. */
  base_colour: number;
  /** Colour changes that a person made in the finished build: [colour in the design, colour to use]. */
  colour_swaps: [number, number][];

  /** Moving joints. The model is one rigid body when the list is empty. */
  joints: JointDefinition[];

  hollow: boolean;
  shell_studs: number;
  reinforce: boolean;
  stability: "balanced" | "strong";
  base_plate: "auto" | "always" | "never";

  image_mode: ImageMode;
  image_depth_studs: number;
  remove_background: boolean;
  dither: boolean;

  /** 0 selects the count automatically. */
  pieces_per_step: number;
  seed: number;
}

/** Cell values other than a catalog colour index. */
export const empty_cell = -1;
/** A filled cell that nobody sees. Any colour can fill it. */
export const hidden_cell = -2;

/** One cell is one stud wide, one stud deep and one plate high. Index = x + nx * (y + ny * z). */
export interface VoxelGrid {
  nx: number;
  ny: number;
  nz: number;
  cells: Int16Array;
  /** How full the source geometry makes each cell, 0..255. */
  coverage: Uint8Array;
  /** User feature constraints. 1 = air, 2 = preserve a filled square cell and its colour. */
  features?: Uint8Array;
}

/** Direction of the low side of a slope, or of the side studs. 0 = +x, 1 = +y, 2 = -x, 3 = -y. */
export type Facing = 0 | 1 | 2 | 3;

export interface Piece {
  part: number;
  colour: number;
  /** Minimum corner in cells. */
  x: number;
  y: number;
  z: number;
  /** Footprint in studs, height in plates. */
  size_x: number;
  size_y: number;
  size_z: number;
  facing: Facing;
  /** Index of the piece that holds this side tile or joint part, or -1 for a normal piece. */
  mounted_on: number;
  /** Rigid group. 0 is fixed. Group n + 1 moves with joint n. */
  group: number;
  /** A separate, vertically removable assembly. */
  section?: "lid";
  /** Matching tyre part ID on the bearing and each of its mounted parts. */
  wheel_set?: number;
}

/** A finished joint in a brick model. */
export interface ModelJoint {
  name: string;
  kind: JointKind;
  axis: Axis;
  /** Group numbers. */
  parent: number;
  child: number;
  /** A point on the axis in millimetres. */
  centre_mm: [number, number, number];
  /** Tested travel in degrees or millimetres, with the other joints at rest. */
  low: number;
  high: number;
  step: number;
  /** The piece of each group that touches the other one. */
  link: [number, number];
  /** Largest turning load from gravity over the travel, in newton millimetres. Only for hinges. */
  load?: number;
  /** Assumed friction of the pin in newton millimetres. Only for hinges. */
  hold?: number;
}

export interface BrickModel {
  nx: number;
  ny: number;
  nz: number;
  pieces: Piece[];
  joints: ModelJoint[];
}

export interface PaletteEntry {
  /** Colour before any change. */
  source: number;
  colour: number;
  pieces: number;
}

export interface Step {
  pieces: number[];
  sub_assemblies: Assembly[];
  /** Camera quarter turn, 0..3. */
  view: number;
}

export interface Assembly {
  id: number;
  steps: Step[];
  /** Every piece in this assembly, nested assemblies included. */
  all_pieces: number[];
  /** True when the assembly cannot be lowered straight down onto the model. */
  attach_from_side: boolean;
}

export interface BomLine {
  part: number;
  colour: number;
  quantity: number;
  unit_cost: number;
}

export interface StabilityReport {
  piece_count: number;
  mass_grams: number;
  /** One connected body means that every piece holds to every other piece. */
  connected: boolean;
  /** Distance from the centre of mass to the edge of the footprint. Negative means that the model falls. */
  balance_margin_mm: number;
  /** Places where one stud group carries more load than the rule of thumb allows. */
  weak_joints: number[][];
  score: number;
}

export interface GenerationResult {
  model: BrickModel;
  /** IDs of the plates and bricks placed by the overhang repair. */
  repaired_pieces?: number[];
  root: Assembly;
  bom: BomLine[];
  stability: StabilityReport;
  cost: number;
  size_mm: [number, number, number];
  palette: PaletteEntry[];
  notes: string[];
}

export type ProgressCallback = (stage: string, fraction: number) => void;
