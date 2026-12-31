type Colour = [name: string, red: number, green: number, blue: number];

interface Box {
  name: string;
  colour?: Colour;
  /** Colours of single faces: low x, high x, low y, high y, low z, high z. */
  faces?: Record<number, Colour>;
  /** With shells, the cube is a surface model. Each shell has its own faces and colour. */
  shells?: { faces: number[]; colour: Colour }[];
}

/** A STEP file with cubes of 10 mm in a row. Each cube is its own part in an assembly. */
export function step_boxes(boxes: Box[]): string {
  const lines: string[] = [];
  const add = (text: string) => `#${lines.push(text)}`;
  const context = add("APPLICATION_CONTEXT('automotive design')");
  add(`APPLICATION_PROTOCOL_DEFINITION('','automotive_design',2000,${context})`);
  const product_context = add(`PRODUCT_CONTEXT('',${context},'mechanical')`);
  const definition_context = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${context},'design')`);
  const units = [add("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))"), add("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))"), add("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())")];
  const accuracy = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-5),${units[0]},'distance_accuracy_value','')`);
  const space = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${accuracy}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${units.join(",")}))REPRESENTATION_CONTEXT('',''))`);
  const numbers = (values: number[]) => values.map((value) => value.toFixed(1)).join(",");
  const point = (values: number[]) => add(`CARTESIAN_POINT('',(${numbers(values)}))`);
  const direction = (values: number[]) => add(`DIRECTION('',(${numbers(values)}))`);
  const axis = direction([0, 0, 1]);
  const across = direction([1, 0, 0]);
  const placement = (values: number[]) => add(`AXIS2_PLACEMENT_3D('',${point(values)},${axis},${across})`);
  const make_product = (name: string, items: string[], type: string) => {
    const product = add(`PRODUCT('${name}','${name}','',(${product_context}))`);
    const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
    const definition = add(`PRODUCT_DEFINITION('design','',${formation},${definition_context})`);
    const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);
    const representation = add(`${type}('${name}',(${items.join(",")}),${space})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${representation})`);
    return { definition, representation };
  };
  const styled: string[] = [];
  const paint = (item: string, [name, ...rgb]: Colour) => {
    const colour = add(`COLOUR_RGB('${name}',${rgb.map((value) => (value / 255).toFixed(9)).join(",")})`);
    const fill = add(`SURFACE_STYLE_FILL_AREA(${add(`FILL_AREA_STYLE('',(${add(`FILL_AREA_STYLE_COLOUR('',${colour})`)}))`)})`);
    const style = add(`PRESENTATION_STYLE_ASSIGNMENT((${add(`SURFACE_STYLE_USAGE(.BOTH.,${add(`SURFACE_SIDE_STYLE('',(${fill}))`)})`)}))`);
    styled.push(add(`STYLED_ITEM('color',(${style}),${item})`));
  };
  const origin = placement([0, 0, 0]);
  const parts = boxes.map(({ name, colour, faces = {}, shells }) => {
    const corner = (bits: number) => [0, 1, 2].map((at) => (bits & (1 << at) ? 10 : 0));
    const vertices = Array.from({ length: 8 }, (_, bits) => add(`VERTEX_POINT('',${point(corner(bits))})`));
    const edges = new Map<string, string>();
    const edge = (from: number, to: number) => {
      const [low, high] = from < to ? [from, to] : [to, from];
      const key = `${low}/${high}`;
      if (!edges.has(key)) {
        const step = corner(high).map((value, at) => (value - corner(low)[at]) / 10);
        edges.set(key, add(`EDGE_CURVE('',${vertices[low]},${vertices[high]},${add(`LINE('',${point(corner(low))},${add(`VECTOR('',${direction(step)},1.)`)})`)},.T.)`));
      }
      return add(`ORIENTED_EDGE('',*,*,${edges.get(key)},${from < to ? ".T." : ".F."})`);
    };
    // Each ring runs counterclockwise from outside.
    const rings = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
    const face_items = rings.map((ring, face) => {
      const loop = add(`EDGE_LOOP('',(${ring.map((from, at) => edge(from, ring[(at + 1) % 4])).join(",")}))`);
      const normal = [0, 1, 2].map((at) => (at === face >> 1 ? (face & 1 ? 1 : -1) : 0));
      const along = [0, 1, 2].map((at) => (at === ((face >> 1) + 1) % 3 ? 1 : 0));
      const plane = add(`PLANE('',${add(`AXIS2_PLACEMENT_3D('',${point(corner(ring[0]))},${direction(normal)},${direction(along)})`)})`);
      return add(`ADVANCED_FACE('',(${add(`FACE_OUTER_BOUND('',${loop},.T.)`)}),${plane},.T.)`);
    });
    if (shells) {
      const items = shells.map((shell) => {
        const item = add(`OPEN_SHELL('',(${shell.faces.map((face) => face_items[face]).join(",")}))`);
        paint(item, shell.colour);
        return item;
      });
      return make_product(name, [add(`SHELL_BASED_SURFACE_MODEL('NONE',(${items.join(",")}))`), origin], "MANIFOLD_SURFACE_SHAPE_REPRESENTATION");
    }
    const solid = add(`MANIFOLD_SOLID_BREP('${name}',${add(`CLOSED_SHELL('',(${face_items.join(",")}))`)})`);
    if (colour) paint(solid, colour);
    for (const [face, face_colour] of Object.entries(faces)) paint(face_items[Number(face)], face_colour);
    return make_product(name, [solid, origin], "ADVANCED_BREP_SHAPE_REPRESENTATION");
  });
  const places = parts.map((_, index) => placement([20 * index, 0, 0]));
  const assembly = make_product("Assembly", [origin, ...places], "SHAPE_REPRESENTATION");
  parts.forEach((part, index) => {
    const use = add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${index}','${index}','',${assembly.definition},${part.definition},$)`);
    const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${use})`);
    const move = add(`ITEM_DEFINED_TRANSFORMATION('','',${origin},${places[index]})`);
    const relation = add(`(REPRESENTATION_RELATIONSHIP('','',${part.representation},${assembly.representation})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${move})SHAPE_REPRESENTATION_RELATIONSHIP())`);
    add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relation},${shape})`);
  });
  add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.join(",")}),${space})`);
  const data = lines.map((text, index) => `#${index + 1}=${text};`).join("\n");
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
