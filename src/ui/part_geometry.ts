import { BufferGeometry, Float32BufferAttribute } from "three";
import { colours, parts } from "../core/catalog";
import { has_stud } from "../core/layout";
import { equipment, wheel_dimensions, hole_height } from "../core/wheel_parts";
import { plate_height_mm, stud_pitch_mm } from "../core/types";
import type { Piece } from "../core/types";

type Point = [number, number, number];

const gap = 0.08;
const stud_radius = 2.4;
const stud_height = 1.7;

export interface PartGeometry {
  surface: BufferGeometry;
  edges: BufferGeometry;
}

/** Pieces with the same key have the same shape and direction. */
export function geometry_key(piece: Piece): string {
  return `${piece.part}/${piece.size_x}/${piece.size_y}/${piece.facing}/${piece.mounted_on >= 0 ? 1 : 0}/${colours[piece.colour]?.transparent ? 1 : 0}/${piece.wheel_set ?? ""}`;
}

class GeometryBuilder {
  readonly triangles: number[] = [];
  readonly lines: number[] = [];

  polygon(points: Point[]): void {
    for (let index = 1; index + 1 < points.length; index++) this.triangles.push(...points[0], ...points[index], ...points[index + 1]);
  }

  outline(points: Point[]): void {
    points.forEach((point, index) => this.lines.push(...point, ...points[(index + 1) % points.length]));
  }

  /** Solid between a profile and its copy. The profile is a convex polygon with its normal opposite to the sweep. */
  extrude(profile: Point[], sweep: Point): void {
    const moved = profile.map((point) => point.map((value, axis) => value + sweep[axis]) as Point);
    this.polygon(profile);
    this.polygon([...moved].reverse());
    this.outline(profile);
    this.outline(moved);
    profile.forEach((point, index) => {
      const next = (index + 1) % profile.length;
      this.polygon([point, moved[index], moved[next], profile[next]]);
      this.lines.push(...point, ...moved[index]);
    });
  }

  box(low: Point, high: Point): void {
    this.extrude([[low[0], low[1], low[2]], [low[0], high[1], low[2]], [high[0], high[1], low[2]], [high[0], low[1], low[2]]], [0, 0, high[2] - low[2]]);
  }

  /** A stud from `base` along `axis`. */
  stud(base: Point, axis: Point, segments: number, has_outline: boolean): void {
    const [side, other]: [Point, Point] = axis[2] !== 0 ? [[1, 0, 0], [0, 1, 0]] : axis[0] !== 0 ? [[0, axis[0], 0], [0, 0, 1]] : [[0, 0, axis[1]], [1, 0, 0]];
    const ring = (height: number): Point[] =>
      Array.from({ length: segments }, (_, index) => {
        const angle = (2 * Math.PI * index) / segments;
        return [0, 1, 2].map((dimension) => base[dimension] + axis[dimension] * height + stud_radius * (Math.cos(angle) * side[dimension] + Math.sin(angle) * other[dimension])) as Point;
      });
    const [bottom, top] = [ring(0), ring(stud_height)];
    this.polygon(top);
    if (has_outline) this.outline(top);
    bottom.forEach((point, index) => {
      const next = (index + 1) % segments;
      this.polygon([point, bottom[next], top[next], top[index]]);
    });
  }

  /** A closed cylinder from `base` along `axis`. */
  cylinder(base: Point, axis: Point, radius: number, length: number, segments: number): void {
    this.extrude(this.circle(base, axis, radius, segments).reverse(), axis.map((value) => value * length) as Point);
  }

  circle(base: Point, axis: Point, radius: number, segments: number): Point[] {
    const [side, other]: [Point, Point] = axis[2] !== 0 ? [[1, 0, 0], [0, 1, 0]] : axis[0] !== 0 ? [[0, 1, 0], [0, 0, 1]] : [[0, 0, 1], [1, 0, 0]];
    return Array.from({ length: segments }, (_, index) => {
      const angle = (2 * Math.PI * index) / segments;
      return [0, 1, 2].map((dimension) => base[dimension] + radius * (Math.cos(angle) * side[dimension] + Math.sin(angle) * other[dimension])) as Point;
    });
  }

  build(): PartGeometry {
    const surface = new BufferGeometry();
    surface.setAttribute("position", new Float32BufferAttribute(this.triangles, 3));
    surface.computeVertexNormals();
    const edges = new BufferGeometry();
    edges.setAttribute("position", new Float32BufferAttribute(this.lines, 3));
    return { surface, edges };
  }
}

/** Revolve a closed radial section about the bearing axis. All surfaces are original
 * approximations of the parts' nominal dimensions, including separate tread, rim and shaft. */
function draw_wheel(g: GeometryBuilder, p: Piece, origin: Point, axis: Point): void {
  const { set, radius: r, width, offset } = wheel_dimensions(p.part, p.wheel_set);
  const { kind } = parts[p.part];
  const at = (a: number, u: number, v: number): Point => [
    origin[0] + axis[0]*(offset+a) - axis[1]*u, origin[1] + axis[1]*(offset+a) + axis[0]*u, origin[2]+v,
  ];
  const polar = (a: number, radius: number, angle: number) => at(a, radius*Math.cos(angle), radius*Math.sin(angle));
  const half = width/2;
  const ring = (profile: number[][], outlines: number[] = [], segments = 48) => {
    const circles = profile.map(([a, radius]) => Array.from({length: segments}, (_,i) => polar(a,radius,i*2*Math.PI/segments)));
    circles.forEach((points,k) => {
      const next = circles[(k+1)%circles.length];
      if (outlines.includes(k)) g.outline(points);
      for (let i=0;i<segments;i++) {
        const j = (i+1)%segments;
        g.polygon([points[i], points[j], next[j], next[i]]);
      }
    });
  };
  if (kind === "wheel_axle") {
    for (const [u,v] of [[2.31,0.91],[0.91,2.31]]) {
      g.extrude([at(-half,-u,-v),at(-half,-u,v),at(-half,u,v),at(-half,u,-v)], axis.map(c=>c*width) as Point);
    }
    ring([[-half,0.1],[-half,r],[-half+0.8,r],[-half+0.8,0.1]], [1,2], 24);
  } else if (kind === "wheel_bush") {
    ring([[-half,2.3],[-half,r],[half,r],[half,2.3]], [0,1,2,3], 24);
  } else if (kind === "tyre") {
    const bead = set.rim/2, shoulder = Math.min(2.6, 0.28*half, (r - bead) * 0.38);
    const tread = r - Math.min(1.4,r*0.052);
    ring([[-half,bead],[-half,tread-shoulder],[-half+shoulder,tread],[half-shoulder,tread],[half,tread-shoulder],[half,bead]], [0,1,4,5],64);
    // Staggered tread blocks. Only the broad sidewalls carry outlines.
    const rows = width > 20 ? 3 : 2, blocks = r < 16 ? 24 : 32;
    const step = (width-1.7*shoulder)/rows;
    for (let row=0;row<rows;row++) for(let n=0;n<blocks;n++) {
      const lo = -half+0.85*shoulder+row*step+0.15, hi = lo+step-0.3;
      const start = (n+(row%2)*0.5)*Math.PI*2/blocks, end = start+Math.PI*1.38/blocks;
      const lean = row%2 ? -0.045 : 0.045;
      const section = (a:number,t:number) => [polar(a,tread-0.4,start+t),polar(a,r,start+t),polar(a,r,end+t),polar(a,tread-0.4,end+t)];
      const a = section(lo,0), b = section(hi,lean);
      g.polygon([...a].reverse());
      g.polygon(b);
      for (let i=0;i<4;i++) g.polygon([a[i],a[(i+1)%4],b[(i+1)%4],b[i]]);
    }
  } else {
    const inner = r - 1.5, hub = Math.min(5,r*0.5);
    ring([[-half,inner],[-half,r],[half,r],[half,inner]], [0,1,2,3]);
    ring([[-half+0.1,2.34],[-half+0.1,hub],[half-1.3,hub],[half-1.3,2.34]], [0,1,2,3],32);
    for (let k=0;k<6;k++) {
      const angle = k*Math.PI/3;
      const spoke = (x:number,y:number) => at(-1.3,x*Math.cos(angle)-y*Math.sin(angle),x*Math.sin(angle)+y*Math.cos(angle));
      g.extrude([spoke(hub-0.3,-1.3),spoke(hub-0.3,1.3),spoke(inner+0.12,1),spoke(inner+0.12,-1)],
        axis.map(c=>c*(half-0.15)) as Point);
    }
  }
}

/** The axle actually passes through this opening. Construct the annular ends from a rectangle and a circle. */
function draw_bearing(g: GeometryBuilder, width: number, depth: number, height: number): void {
  const x_axis = depth > width;
  const at = (w: number, u: number, v: number): Point => x_axis ? [w,depth/2+u,hole_height+v] : [width/2+u,w,hole_height+v];
  const angles = Array.from({length:32},(_,i)=>i*Math.PI/16);
  for (const u of [-8+gap,8-gap]) for (const v of [-hole_height,height-hole_height]) angles.push((Math.atan2(v,u)+2*Math.PI)%(2*Math.PI));
  angles.sort((a,b)=>a-b);
  const section = (w: number, outside: boolean) => angles.map(angle => {
    const u = Math.cos(angle), v = Math.sin(angle);
    const radius = outside ? Math.min((8-gap)/Math.abs(u), (v < 0 ? hole_height : height-hole_height)/Math.abs(v)) : 2.44;
    return at(w,radius*u,radius*v);
  });
  const loops = [section(gap,false),section(gap,true),section(8-gap,true),section(8-gap,false)];
  for (let i=0;i<4;i++) {
    const a=loops[i], b=loops[(i+1)%4];
    g.outline(a);
    for (let j=0;j<angles.length;j++) {
      const n=(j+1)%angles.length;
      g.polygon([a[j],a[n],b[n],b[j]]);
    }
  }
}

/** Draw surface parts in their actual orientation. The inset of the curved slope leaves
 * room for the underlying plate. The center of a window frame stays visibly open. */
function shaped(g: GeometryBuilder, p: Piece, w: number, d: number, h: number, segments: number): boolean {
  const {kind}=parts[p.part];
  const [dx,dy]=[[1,0],[0,1],[-1,0],[0,-1]][p.facing];
  const horizontal=w>=d;
  const sweep:Point = [0,0,h];
  const span=(dx ? d : w)-2*gap, run=(dx ? w : d)-2*gap;
  const profile=(outline:number[][], aside = 0, length = span) => {
    const points=outline.map(([a,z]):Point=>dx===1?[a+gap,aside+gap,z]:dx===-1?[w-gap-a,d-gap-aside,z]:dy===1?[w-gap-aside,gap+a,z]:[gap+aside,d-gap-a,z]);
    g.extrude(points, [-dy*length,dx*length,0]);
  };
  const bar=(start:number, end:number, bottom:number, top:number) => {
    if (horizontal) g.box([start,gap,bottom],[end,d-gap,top]);
    else g.box([gap,start,bottom],[w-gap,end,top]);
  };
  switch(kind) {
    case "bow": {
      // At the low end only a small lip rises above the mounting plate.
      const arc=(i:number) => [run*i/12,h-(h-1.6)*(1-Math.sqrt(1-0.75*(i/12)**2))*2];
      for (const start of [0,6]) {
        const base=start ? 0 : plate_height_mm;
        profile([[run*start/12,base],[run*(start+6)/12,base], ...Array.from({length:7},(_,k)=>arc(start+6-k))]);
      }
      break;
    }
    case "round":
    case "round_tile":
    case "cone": {
      const r=Math.min(w,d)/2-gap;
      const rings=(z:number,radius:number) => {
        const total=Math.max(16,2*segments);
        return Array.from({length:total},(_,i):Point=>{
          const angle=2*Math.PI*i/total;
          const x=(w-d>0?Math.sign(Math.cos(angle)+1e-6)*(w-d)/2:0)+w/2;
          const y=(d-w>0?Math.sign(Math.sin(angle)+1e-6)*(d-w)/2:0)+d/2;
          return [x+radius*Math.cos(angle),y+radius*Math.sin(angle),z];
        });
      };
      const low=rings(0,r), high=rings(h,kind==="cone"?2.75:r);
      g.polygon(high);
      g.polygon([...low].reverse());
      g.outline(high);
      g.outline(low);
      for (let i=0;i<low.length;i++) {
        const j=(i+1)%low.length;
        g.polygon([low[i],low[j],high[j],high[i]]);
      }
      break;
    }
    case "corner":
    case "wedge": {
      const signX = p.facing===0 || p.facing===3 ? 1 : -1;
      const signY = p.facing===0 || p.facing===1 ? 1 : -1;
      if (kind==="wedge") {
        const points = [[-1,-1],[-1,1],[0,1],[1,0],[1,-1]].map(([u,v]):Point=>[w/2+signX*u*(w/2-gap),d/2+signY*v*(d/2-gap),0]);
        g.extrude(points,sweep);
      } else {
        const y = signY>0 ? gap : d/2;
        g.box([gap,y,0],[w-gap,y+d/2-gap,h]);
        g.box([signX>0?gap:w/2,signY>0?d/2:gap,0],[signX>0?w/2:w-gap,signY>0?d-gap:d/2,h]);
      }
      break;
    }
    case "windscreen":
      profile([[0,0],[run,0],[run,1.6],[0,1.6]]);
      profile([[0,h-1.6],[run-1.6,1.6],[run,1.6],[stud_pitch_mm,h],[0,h]]);
      for (const across of [0,span-1.5]) profile([[0,1.6],[run-1.6,1.6],[stud_pitch_mm,h-1.6],[0,h-1.6]],across,1.5);
      break;
    case "panel":
      profile([[0,0],[run,0],[run,3.16],[0,3.16]]);
      profile([[run-1.6,3.16],[run,3.16],[run,h],[run-1.6,h]]);
      if (p.size_z===6) {
        for(const across of [0,span-1.4]) profile([[0,3.16],[run-1.6,3.16],[run-1.6,h-1.6],[0,h-1.6]],across,1.4);
        profile([[0,h-1.6],[run-1.6,h-1.6],[run-1.6,h],[0,h]]);
      }
      break;
    case "grille": {
      const width=Math.max(w,d);
      bar(gap,width-gap,0,1.8);
      bar(gap,1.55,1.8,h);
      bar(width-1.55,width-gap,1.8,h);
      for (const y of [gap,3.3,6.6]) {
        if (horizontal) g.box([1.55,y,1.8],[width-1.55,y+1.3,h]);
        else g.box([y,1.55,1.8],[y+1.3,width-1.55,h]);
      }
      break;
    }
    case "window":
    case "arch": {
      const width=Math.max(w,d), side=kind==="arch" ? 8:1.45, bottom=kind==="arch" ? 0:2.5;
      bar(gap,side,0,h);
      bar(width-side,width-gap,0,h);
      if (bottom) bar(side,width-side,0,bottom);
      if (kind==="window") bar(side,width-side,h-1.5,h);
      else {
        // Shallow circular relief between the two full support feet.
        const path=Array.from({length:13},(_,i):Point=>{
          const x=side+i*(width-2*side)/12;
          const z=1.8+4*Math.sin(Math.PI*i/12);
          return horizontal?[x,gap,z]:[gap,x,z];
        });
        for(let i=0;i<12;i++){
          const a=path[i], b=path[i+1];
          g.extrude([a,b,[b[0],b[1],h],[a[0],a[1],h]],horizontal?[0,d-2*gap,0]:[w-2*gap,0,0]);
        }
      }
      break;
    }
    default: return false;
  }
  return true;
}

/** Shape of a piece in millimetres. The origin is the minimum corner of its cells. */
export function make_part_geometry(piece: Piece, stud_segments: number, has_stud_outlines = true, with_studs = true): PartGeometry {
  const builder = new GeometryBuilder();
  const { kind } = parts[piece.part];
  const width = piece.size_x * stud_pitch_mm;
  const depth = piece.size_y * stud_pitch_mm;
  const height = piece.size_z * plate_height_mm;
  const low: Point = [gap, gap, 0];
  const high: Point = [width - gap, depth - gap, height - 0.04];
  const [facing_x, facing_y] = [[1, 0], [0, 1], [-1, 0], [0, -1]][piece.facing];

  const middle: Point = [width / 2, depth / 2, 0];
  if (equipment(piece.part)) {
    draw_wheel(builder, piece, [middle[0],middle[1],hole_height], [facing_x,facing_y,0]);
    return builder.build();
  }
  if (kind === "pin") {
    const axis: Point = facing_x !== 0 ? [1, 0, 0] : [0, 1, 0];
    const start: Point = facing_x !== 0 ? [0.1, depth / 2, hole_height] : [width / 2, 0.1, hole_height];
    builder.cylinder(start, axis, 2.4, 2 * stud_pitch_mm - 0.2, stud_segments);
    return builder.build();
  }
  if (kind === "axle") {
    builder.cylinder([middle[0], middle[1], 0], [0, 0, 1], 2.2, height, 4);
    return builder.build();
  }
  if (kind === "bush") {
    builder.cylinder([middle[0], middle[1], piece.facing === 0 ? height - 8 : 0], [0, 0, 1], 3.6, 7.9, stud_segments);
    return builder.build();
  }
  if (kind === "turntable_top") {
    builder.cylinder([middle[0], middle[1], 1.6], [0, 0, 1], 7, height - 1.64, 2 * stud_segments);
    add_studs();
    return builder.build();
  }
  if (piece.mounted_on >= 0) {
    // One plate thick, on the side of the cell that touches the wall.
    if (facing_x > 0) high[0] = plate_height_mm;
    if (facing_x < 0) low[0] = width - plate_height_mm;
    if (facing_y > 0) high[1] = plate_height_mm;
    if (facing_y < 0) low[1] = depth - plate_height_mm;
    builder.box(low, high);
    return builder.build();
  }

  if (shaped(builder, piece, width, depth, high[2], stud_segments)) {
    add_studs();
    return builder.build();
  }
  if (kind === "slope" || kind === "inverted_slope" || kind === "cheese_slope") {
    // Profile across the slope: distance from the back, then height.
    const run = (facing_x !== 0 ? width : depth) - 2 * gap;
    const profile: [number, number][] =
      kind === "slope" ? [[0, 0], [run, 0], [run, 1.6], [stud_pitch_mm - gap, high[2]], [0, high[2]]]
      : kind === "inverted_slope" ? [[0, 0], [stud_pitch_mm - gap, 0], [run, height - 1.6], [run, high[2]], [0, high[2]]]
      : [[0, 0], [run, 0], [run, 1.6], [1.6, height - 0.96], [0, height - 0.96]];
    const place = ([distance, z]: [number, number]): Point =>
      facing_x > 0 ? [gap + distance, gap, z] : facing_x < 0 ? [width - gap - distance, depth - gap, z]
      : facing_y > 0 ? [width - gap, gap + distance, z] : [gap, depth - gap - distance, z];
    const span = (facing_x !== 0 ? depth : width) - 2 * gap;
    builder.extrude(profile.map(place), facing_x !== 0 ? [0, facing_x * span, 0] : [-facing_y * span, 0, 0]);
  } else if (kind === "pin_brick") {
    draw_bearing(builder,width,depth,high[2]);
  } else if (kind === "round_brick") {
    builder.cylinder([middle[0], middle[1], 0], [0, 0, 1], width / 2 - gap, high[2], 2 * stud_segments);
  } else if (kind === "turntable_base") {
    builder.box(low, [high[0], high[1], 1.56]);
  } else {
    builder.box(low, high);
  }
  if (kind === "pin_brick") {
    // Draw the rim of the hole on both faces.
    const axis: Point = piece.size_x < piece.size_y ? [1, 0, 0] : [0, 1, 0];
    for (const end of [0, 1]) {
      const centre: Point = axis[0] ? [end ? width : 0, middle[1], hole_height] : [middle[0], end ? depth : 0, hole_height];
      builder.outline(builder.circle(centre, axis, 3.2, stud_segments));
      builder.outline(builder.circle(centre, axis, 2.4, stud_segments));
    }
  }

  add_studs();
  return builder.build();

  function add_studs(): void {
    if (!with_studs) return;
    for (let y = 0; y < piece.size_y; y++) {
      for (let x = 0; x < piece.size_x; x++) {
        if (has_stud(piece, piece.x + x, piece.y + y)) builder.stud([(x + 0.5) * stud_pitch_mm, (y + 0.5) * stud_pitch_mm, high[2]], [0, 0, 1], stud_segments, has_stud_outlines);
        if (kind !== "side_stud_brick") continue;
        // The side studs sit 4 mm and 12 mm above the bottom of the 16 mm brick.
        for (const level of [4, 12]) {
          const centre: Point = [(x + 0.5) * stud_pitch_mm, (y + 0.5) * stud_pitch_mm, level];
          centre[0] += facing_x * (stud_pitch_mm / 2 - gap);
          centre[1] += facing_y * (stud_pitch_mm / 2 - gap);
          builder.stud(centre, [facing_x, facing_y, 0], stud_segments, has_stud_outlines);
        }
      }
    }
  }
}
