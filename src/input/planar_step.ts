import { ShapeUtils, Vector2 } from "three";
import { colour_key, import_step, read_step_text } from "./step_text";
import type { StepBody, StepMesh, StepScene } from "./step_text";

interface RecordData { id: number; type: string; row: string }
type Records = Map<number, RecordData>;
const representation = "ADVANCED_BREP_SHAPE_REPRESENTATION";
const presentation = "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION";
const solid = "MANIFOLD_SOLID_BREP";

function require_shape(condition: unknown): asserts condition {
  if (!condition) throw new Error("Use the general STEP reader.");
}

function refs(row: string): number[] {
  const ids: number[] = [];
  for (const match of row.replace(/'[^']*'/g, "").matchAll(/#(\d+)/g)) ids.push(Number(match[1]));
  return ids;
}

function forward(row: string) {
  const flag = /\.(T|F)\.\s*\)\s*$/.exec(row);
  require_shape(flag);
  return flag[1] === "T";
}

function vector(row: string) {
  const match = /\(\s*([+\-0-9.E]+)\s*,\s*([+\-0-9.E]+)\s*,\s*([+\-0-9.E]+)\s*\)\s*\)\s*$/.exec(row);
  require_shape(match);
  const point = match.slice(1).map(Number);
  require_shape(point.every(Number.isFinite));
  return point;
}

/** A triangulator may simplify a row of collinear points that also belong to
 * perpendicular faces. Split a long edge at those exact CAD vertices so every
 * shared edge has an identical counterpart, even between thousands of holes. */
export function triangulate(loops: Vector2[][]): number[][] {
  const points = loops.flat();
  const triangles = ShapeUtils.triangulateShape(loops[0],loops.slice(1));
  const count = points.length;
  const key = (a: number,b: number) => Math.min(a,b)*count + Math.max(a,b);
  const remaining = new Set<number>();
  const toggle = (a:number,b:number) => {
    const k = key(a,b);
    if (!remaining.delete(k)) remaining.add(k);
  };
  let start = 0;
  for (const loop of loops) {
    for (let i=0;i<loop.length;i++) toggle(start+i,start+(i+1)%loop.length);
    start += loop.length;
  }
  const flip = ([a,b,c]: number[]) => { toggle(a,b); toggle(b,c); toggle(c,a); };
  const faces = triangles.filter(([a,b,c]) => {
    const p=points[a], q=points[b], r=points[c];
    return (q.x-p.x)*(r.y-p.y)!==(q.y-p.y)*(r.x-p.x);
  });
  faces.forEach(flip);
  if (!remaining.size) return faces;
  const missing = new Set<number>();
  for (const k of remaining) { missing.add(k%count); missing.add(Math.floor(k/count)); }
  let budget = 50_000_000;
  for (let index=0;index<faces.length;index++) {
    const tri = faces[index];
    for (let i=0;i<3;i++) {
      const a=tri[i], b=tri[(i+1)%3], c=tri[(i+2)%3];
      if (!remaining.has(key(a,b))) continue;
      const p=points[a], q=points[b];
      const dx=q.x-p.x, dy=q.y-p.y, length2=dx*dx+dy*dy;
      let best = -1, distance = Infinity;
      for (const id of missing) {
        require_shape(--budget > 0);
        if (id===a || id===b || id===c) continue;
        const x=points[id].x-p.x, y=points[id].y-p.y;
        const t=x*dx+y*dy;
        if (t<=0 || t>=length2 || Math.abs(x*dy-y*dx)>1e-9*Math.sqrt(length2)) continue;
        const d = Math.abs(t-0.5*length2);
        if (d<distance) { best=id; distance=d; }
      }
      if (best<0) continue;
      flip(tri);
      faces[index]=[a,best,c];
      faces.push([best,b,c]);
      flip(faces[index]);
      flip(faces[faces.length-1]);
      index--;
      break;
    }
  }
  require_shape(!remaining.size);
  return faces;
}

/** Tessellate a closed planar B-rep from its shared CAD vertices. Each face has a
 * single outer polygon and zero or more holes. Do not flatten an analytic curve,
 * accept a broken edge chain, or guess an ambiguous inside/outside orientation. */
function planar_mesh(records: Records, id: number, body: StepBody): StepMesh {
  const row = (id: number, ...types: string[]) => {
    const item = records.get(id);
    require_shape(item && types.includes(item.type));
    return item.row;
  };
  const vertices = new Map<number, number>();
  const point = (id: number) => vector(row(id, "CARTESIAN_POINT"));
  const points: number[][] = [];
  const vertex = (v: number) => {
    if (!vertices.has(v)) {
      vertices.set(v,points.length);
      points.push(point(refs(row(v,"VERTEX_POINT"))[0]));
    }
    return vertices.get(v)!;
  };
  const edges = new Map<number, number>();
  const ring = (bound: number) => {
    const boundary = row(bound, "FACE_OUTER_BOUND", "FACE_BOUND");
    const loop = row(refs(boundary)[0],"EDGE_LOOP");
    const path: number[] = [];
    let previous: number | undefined;
    for (const item of refs(loop)) {
      const oriented = row(item,"ORIENTED_EDGE");
      const edge = refs(oriented)[0];
      const [a,b,curve] = refs(row(edge,"EDGE_CURVE"));
      row(curve,"LINE");
      const same = forward(oriented);
      const [start,end] = same ? [a,b] : [b,a];
      require_shape(previous === undefined || previous === start);
      path.push(vertex(start));
      previous = end;
      const sign = same === forward(boundary) ? 1 : -1;
      if (edges.has(edge)) {
        require_shape(edges.get(edge) === -sign);
        edges.set(edge,0);
      } else edges.set(edge,sign);
    }
    require_shape(path.length >= 3 && previous !== undefined && path[0] === vertex(previous));
    return path;
  };

  const index: number[] = [];
  const faces: NonNullable<StepMesh["brep_faces"]> = [];
  const shells = refs(row(id,solid));
  require_shape(shells.length === 1);
  const face_ids = refs(row(shells[0],"CLOSED_SHELL"));
  require_shape(face_ids.length === body.faces.length);
  for (const face of face_ids) {
    const text = row(face,"ADVANCED_FACE");
    const items = refs(text);
    const plane = row(items.pop()!, "PLANE");
    const [base,axis] = refs(row(refs(plane)[0], "AXIS2_PLACEMENT_3D"));
    const origin = point(base);
    const normal = vector(row(axis,"DIRECTION"));
    const magnitude = Math.hypot(...normal);
    require_shape(magnitude > 0);
    const z = normal.reduce((best,v,i) => Math.abs(v)>Math.abs(normal[best]) ? i : best,0);
    const x = (z+1)%3, y = (z+2)%3;
    const outer = items.filter(i => records.get(i)?.type === "FACE_OUTER_BOUND");
    require_shape(outer.length === 1);
    const rings = [outer[0], ...items.filter(i => i!==outer[0])].map(ring);
    const projected = rings.map(path => path.map(v => {
      const p = points[v];
      const off = normal.reduce((d,n,i) => d+n*(p[i]-origin[i]),0);
      require_shape(Math.abs(off) <= 1e-5 * magnitude);
      return new Vector2(p[x]-origin[x],p[y]-origin[y]);
    }));
    const area = projected.reduce((sum,loop,i) => sum+(i ? -1 : 1)*Math.abs(ShapeUtils.area(loop)),0);
    require_shape(area > 0);
    const first = index.length / 3;
    const ids = rings.flat();
    const positive = (normal[z] > 0) === forward(text);
    let measured = 0;
    for (const [i,j,k] of triangulate(projected)) {
      const [a,b,c] = [points[ids[i]],points[ids[j]],points[ids[k]]];
      const signed = (b[x]-a[x])*(c[y]-a[y]) - (b[y]-a[y])*(c[x]-a[x]);
      if (signed === 0) continue;
      measured += Math.abs(signed) / 2;
      index.push(ids[i], ids[(signed>0)===positive ? j : k], ids[(signed>0)===positive ? k : j]);
    }
    require_shape(index.length / 3 > first && Math.abs(measured-area) <= area*1e-6);
    faces.push({ first, last:index.length/3-1, color:body.faces[faces.length]?.rgb ?? null });
  }
  require_shape([...edges.values()].every(balance => balance === 0));
  // Check the triangles themselves in addition to the source edge loops.
  const unmatched = new Set<number>();
  for (let at=0;at<index.length;at+=3) for (let k=0;k<3;k++) {
    const a=index[at+k], b=index[at+(k+1)%3];
    if (!unmatched.delete(b*points.length+a)) {
      const key = a*points.length+b;
      require_shape(!unmatched.has(key));
      unmatched.add(key);
    }
  }
  require_shape(unmatched.size === 0);
  const name = body.product && body.name && body.product !== body.name ? body.product+" / "+body.name : body.name || body.product;
  return { name, solid:true, attributes:{position:{array:points.flat()}}, index:{array:index}, brep_faces:faces, color:body.colour?.rgb };
}

/** Remove only the converted solids and their privately owned entities. Always
 * retain shared points, axes, units and styles used by the remaining CAD. */
function remainder(source: string, records: Records, extracted: Set<number>): Uint8Array {
  const discard = new Set(extracted);
  for (const id of discard) for (const child of refs(records.get(id)!.row)) discard.add(child);
  for (const item of records.values()) {
    if (item.type === "STYLED_ITEM" && discard.has(refs(item.row).at(-1)!)) discard.add(item.id);
  }
  for (const item of records.values()) {
    const layer = item.type === "PRESENTATION_LAYER_ASSIGNMENT";
    if (item.type !== representation && item.type !== presentation && !layer) continue;
    const ids = refs(item.row);
    const all = layer ? ids : ids.slice(0,-1);
    const kept = all.filter(id => !discard.has(id));
    if (kept.length === all.length) continue;
    if (!kept.length) {
      require_shape(item.type === presentation || layer);
      discard.add(item.id);
      continue;
    }
    const list = /\(\s*#\d+(?:\s*,\s*#\d+)*\s*\)/;
    require_shape(list.test(item.row));
    item.row = item.row.replace(list,"(#"+kept.join(",#")+")");
  }
  const shared = new Set<number>();
  const retain = (id: number) => {
    for (const child of refs(records.get(id)!.row)) if (discard.delete(child)) shared.add(child);
  };
  for (const id of records.keys()) if (!discard.has(id)) retain(id);
  for (const id of shared) retain(id);
  for (const id of extracted) require_shape(discard.has(id));
  const rows = [source.slice(0,source.indexOf("DATA;")+5)];
  for (const {id,row} of records.values()) if (!discard.has(id)) rows.push("#"+id+"="+row+";");
  rows.push(source.slice(source.indexOf("ENDSEC;",source.indexOf("DATA;"))));
  return new TextEncoder().encode(rows.join("\n"));
}

interface Split {
  remaining?: Uint8Array;
  order: number[];
  ready: Map<number, StepMesh>;
  colour_names: Record<string,string>;
}

/** Dense perforated sheets can take minutes in the general reader. This exact
 * path deliberately excludes assemblies, transforms, non-mm units and overrides.
 * Any unsupported syntax or topology falls back to the untouched source file. */
export function split_planar(content: Uint8Array, min_faces = 2000): Split | undefined {
  const source = new TextDecoder("latin1").decode(content);
  if (!source.includes(solid) || /OVER_RIDING_STYLED_ITEM|TRANSFORMATION|MAPPED_ITEM|ASSEMBLY_USAGE_OCCURRENCE|[^\x00-\x7f]/.test(source)) return;
  const units = source.match(/LENGTH_UNIT\s*\([^;]+;/g);
  if (!units?.length || !units.every(u => /SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\./.test(u))) return;
  const bodies = read_step_text(content,false).bodies;
  if (!bodies.some(b => b.solid && b.faces.length >= min_faces)) return;
  const records: Records = new Map();
  const ids: number[] = [];
  const shapes: number[] = [];
  const end = source.indexOf("ENDSEC;",source.indexOf("DATA;"));
  if (end < 0 || source.lastIndexOf("DATA;") !== source.indexOf("DATA;")) return;
  for (let at=source.indexOf("DATA;")+5;at<end;) {
    const next = source.indexOf(";",at);
    if (next < 0 || next >= end) {
      if (source.slice(at,end).trim()) return;
      break;
    }
    const entity = /^\s*#(\d+)\s*=\s*([A-Z0-9_]*)\s*\(/.exec(source.slice(at,Math.min(next,at+100)));
    if (!entity) return;
    const id = Number(entity[1]), type=entity[2];
    const row = source.slice(at+entity[0].indexOf("=")+1,next).trim();
    if (records.has(id)) return;
    records.set(id,{id,type,row});
    if (type === solid) ids.push(id);
    if (type === representation) shapes.push(id);
    at=next+1;
  }
  if (ids.length!==bodies.length || shapes.length!==1) return;
  const order = refs(records.get(shapes[0])!.row).filter(id=>records.get(id)?.type===solid);
  if (order.length !== ids.length || new Set(order).size !== ids.length) return;

  const ready = new Map<number, StepMesh>();
  const colour_names: Record<string,string> = {};
  bodies.forEach((body,i) => {
    if (body.faces.length < min_faces) return;
    try {
      ready.set(ids[i],planar_mesh(records,ids[i],body));
      for (const c of [body.colour,...body.faces]) if (c?.name) colour_names[colour_key(c.rgb)] ??= c.name;
    } catch { /* curved or invalid topology stays with OCCT */ }
  });
  if (!ready.size) return;
  const remaining = ready.size===order.length ? undefined : remainder(source,records,new Set(ready.keys()));
  return { remaining, order, ready, colour_names };
}

export function read_cad(...args: Parameters<typeof import_step>): StepScene {
  const [reader,content,settings,report] = args;
  if (content.length >= 2_000_000 && settings.linearUnit === "millimeter") {
    try {
      report?.("Checking for dense planar solids",0.14);
      const split = split_planar(content);
      if (split) {
        const { remaining, order, ready, colour_names } = split;
        const other = remaining ? import_step(reader,remaining,settings,report) : undefined;
        require_shape((other?.meshes.length ?? 0) + ready.size === order.length);
        let next = 0;
        const meshes = order.map(id => ready.get(id) ?? other!.meshes[next++]);
        return { meshes, root:{ name:"", children:[], meshes:[] }, colour_names:{...other?.colour_names,...colour_names} };
      }
    } catch { /* fall back to the original file */ }
  }
  return import_step(...args);
}
