import { expect, test } from "vitest";
import { Vector2 } from "three";
import { split_planar, triangulate } from "../src/input/planar_step";
import { read_step_text } from "../src/input/step_text";
import { step_boxes } from "./step_boxes";

const bytes = (source:string) => new TextEncoder().encode(source);
const sample = () => step_boxes([
  {name:"Shell",colour:["Metal",123,123,123],faces:{4:["Glass",80,104,155]}},
  {name:"Handle",colour:["Orange",200,96,0]},
],true);

test("a closed planar STEP solid keeps face boundaries, winding, names and colors", () => {
  const result = split_planar(bytes(sample()),6)!;
  expect(result.remaining).toBeUndefined();
  expect(result.order).toHaveLength(2);
  const m=result.ready.get(result.order[0])!;
  expect(m.solid).toBe(true);
  expect(m.name).toBe("Part / Shell");
  expect(m.index.array).toHaveLength(36);
  expect(m.brep_faces!.map(f => [f.first,f.last])).toEqual([[0,1],[2,3],[4,5],[6,7],[8,9],[10,11]]);
  expect(result.colour_names["80,104,155"]).toEqual("Glass");
  expect(m.brep_faces![4].color!.map(c=>Math.round(255*c))).toEqual([80,104,155]);
  expect(m.attributes.position.array).toHaveLength(24);
  const vertex = (i:number) => m.attributes.position.array.slice(m.index.array[i]*3,m.index.array[i]*3+3);
  let sum=0;
  for(let i=0;i<36;i+=3) {
    const [a,b,c]=vertex(i), [d,e,f]=vertex(i+1), [g,h,j]=vertex(i+2);
    sum += a*(e*j-f*h) - b*(d*j-f*g) + c*(d*h-e*g);
  }
  expect(sum/6).toBeCloseTo(1000);
});

test("an unsupported curve stays with OCCT together with its styles and references", () => {
  const partial = split_planar(bytes(sample().replace("LINE(","CUSTOM_CURVE(")),6)!;
  expect(partial.ready.size).toBe(1);
  const {bodies} = read_step_text(partial.remaining!);
  expect(bodies.map(b=>b.name)).toEqual(["Shell"]);
  expect(bodies[0].faces[4]?.name).toBe("Glass");
  const data=new TextDecoder().decode(partial.remaining);
  const declared=new Set([...data.matchAll(/#(\d+)=/g)].map(m=>m[1]));
  expect([...data.matchAll(/#(\d+)/g)].every(m=>declared.has(m[1]))).toBe(true);
});

test("assemblies, different units and broken edge chains stay with the general reader", () => {
  expect(split_planar(bytes(step_boxes([{name:"One"}])),6)).toBeUndefined();
  expect(split_planar(bytes(sample().replace(".MILLI.",".CENTI.")),6)).toBeUndefined();
  const body=step_boxes([{name:"One"}],true);
  const invalid=body.replace(/ORIENTED_EDGE\(([^)]+)\)/,s=>s.includes(".T.")?s.replace(".T.",".F."):s.replace(".F.",".T."));
  expect(invalid).not.toEqual(body);
  expect(split_planar(bytes(invalid),6)).toBeUndefined();
});

test("a perforated face keeps every shared edge along rows of collinear holes", () => {
  function loop(x:number,y:number,size:number) {
    return [[x,y],[x+size,y],[x+size,y+size],[x,y+size]].map(([u,v])=>new Vector2(u,v));
  }
  const loops = [loop(0,0,10),loop(1,2,2),loop(4,2,2),loop(7,2,2)];
  const faces = triangulate(loops);
  expect(faces).toHaveLength(20);
  const points=loops.flat();
  let area=0;
  const edges=new Map<string,number>();
  for (const face of faces) {
    const [a,b,c]=face.map(i=>points[i]);
    area+=Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x))/2;
    for(let i=0;i<3;i++) {
      const key=[face[i],face[(i+1)%3]].sort((a,b)=>a-b).join(",");
      edges.set(key,(edges.get(key)??0)+1);
    }
  }
  expect(area).toBe(88);
  expect([...edges.values()].filter(n=>n===1)).toHaveLength(16);
});
