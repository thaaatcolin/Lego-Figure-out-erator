import { expect, test } from "vitest";
import { colours, is_available, parts } from "../src/core/catalog";
import { ldraw_placement } from "../src/core/exports";
import { has_stud, has_tube, Layout, tube_level } from "../src/core/layout";
import { finish_surfaces, place_bows, place_glazing } from "../src/core/special";
import { empty_cell } from "../src/core/types";
import type { Piece } from "../src/core/types";

const black = colours.findIndex(c => c.name==="Black");
const code = (part:string) => parts.findIndex(p=>p.rebrickable===part);
function blank() {
  const [nx,ny,nz]=[6,6,10];
  const cells=new Int16Array(nx*ny*nz).fill(empty_cell);
  const layout = new Layout({nx,ny,nz,cells,coverage:new Uint8Array(cells.length),features:new Uint8Array(cells.length)}, {
    style:"bricks_and_plates", use_tiles:true, use_side_studs:false, use_special:true, use_slopes:true, common_only:false,
    filler_colour:black, band_origin:0, base_plates:0,
  });
  const cell=(x:number,y:number,z:number,c=black,density=255) => {
    const i=layout.index_of(x,y,z);
    cells[i]=c;
    layout.grid.coverage[i]=density;
  };
  const place=(number:string,x:number,y:number,z:number,c=black,density=255) => {
    const part=code(number);
    const {length:size_x,width:size_y,height:size_z}=parts[part];
    const p:Piece={part,x,y,z,colour:c,size_x,size_y,size_z,facing:0,group:0,mounted_on:-1};
    for(let i=x;i<x+size_x;i++) for(let j=y;j<y+size_y;j++) for(let k=z;k<z+size_z;k++) cell(i,j,k,c,density);
    layout.add(p);
    return p;
  };
  const filled=()=>layout.pieces.filter((p):p is Piece=>!!p);
  return {layout,cell,place,filled};
}

test("an exact window recess takes an open frame unless the opening is protected",()=>{
  const {layout,cell,filled}=blank();
  for(let x=1;x<=4;x++) for(let z=0;z<=7;z++) if(x===1||x===4||z===0||z===7) cell(x,2,z);
  const i=layout.index_of(2,2,2);
  layout.grid.features![i]=1;
  place_glazing(layout);
  expect(filled()).toHaveLength(0);
  layout.grid.features![i]=0;
  place_glazing(layout);
  expect(filled().map(p=>p.part)).toEqual([code("60592")]);
});

test("glazing needs a fully supported transparent slope and has only two rear studs",()=>{
  const {layout,cell,filled}=blank();
  const transparent=colours.findIndex((c,i)=>c.transparent && is_available(code("3823"),i));
  for(let y=1;y<=4;y++) for(let x=1;x<=2;x++) {
    cell(x,y,0);
    for(let z=1;z<=(x===1?6:2);z++)cell(x,y,z,transparent);
  }
  cell(2,3,0,empty_cell,0);
  place_glazing(layout);
  expect(filled()).toHaveLength(0);
  cell(2,3,0);
  place_glazing(layout);
  const p=filled()[0];
  expect(p.part).toBe(code("3823"));
  expect([1,2,3,4].map(y=>has_stud(p,1,y))).toEqual([true,false,false,true]);
  expect(has_stud(p,2,4)).toBe(false);
  expect(ldraw_placement(p).origin.every(Number.isFinite)).toBe(true);
});

test.each([1,2])("a %i-stud curved slope leaves room for the high side's seat",width=>{
  const {layout,cell,filled}=blank();
  for(let y=2;y<2+width;y++){
    cell(1,y,1);cell(1,y,2);cell(2,y,0);cell(2,y,1,black,125);
  }
  place_bows(layout);
  const p=filled()[0];
  expect(p.part).toBe(code(width===1?"11477":"15068"));
  expect(tube_level(p,1,2)).toBe(2);
  expect(tube_level(p,2,2)).toBe(1);
  expect(layout.owner_at(1,2,1)).toBe(-1);
  expect(layout.owner_at(1,2,2)).toBe(0);
  expect(has_stud(p,1,2)).toBe(false);
});

test.each([0,1,2,3])("corner or wedge at quadrant %i never gives the missing stud a connection",hole=>{
  for(const partial of [true,false]) {
    const {layout,place,filled}=blank();
    for(let at=0;at<4;at++) if(at!==hole)place("3024",2+at%2,2+Math.floor(at/2),1);
    const mx=2+hole%2, my=2+Math.floor(hole/2);
    if(partial)layout.grid.coverage[layout.index_of(mx,my,1)]=100;
    finish_surfaces(layout);
    expect(filled()).toHaveLength(1);
    const p=filled()[0];
    expect(p.part).toBe(code(partial?"26601":"2420"));
    for(let i=2;i<4;i++)for(let j=2;j<4;j++){
      expect(has_stud(p,i,j)).toBe(i!==mx||j!==my);
      expect(has_tube(p,i,j)).toBe(i!==mx||j!==my);
    }
  }
});

test("a spanning arch has two feet, while an occupied opening keeps its rectangular brick",()=>{
  for (const blocked of [false,true]) {
    const {layout,place}=blank();
    place("3005",1,1,0); place("3005",3,1,0);
    if(blocked)place("3005",2,1,0);
    const p=place("3622",1,1,3);
    finish_surfaces(layout);
    expect(p.part).toBe(code(blocked?"3622":"4490"));
    expect(has_tube(p,2,1)).toBe(blocked);
  }
});

test("a panel never replaces a protected upper brick",()=>{
  const {layout,place,filled}=blank();
  place("3004",1,2,1,black,110);
  place("3004",1,2,4,black,110);
  layout.grid.features![layout.index_of(2,2,5)] = 2;
  finish_surfaces(layout);
  expect(filled().map(p=>parts[p.part].kind)).toEqual(["brick","brick"]);
});

test("short exposed panels and double-height supported panels are distinct",()=>{
  for(const high of [true,false]) {
    const {layout,place,filled}=blank();
    place("3004",1,2,1,black,110);
    if(high)place("3004",1,2,4,black,110);
    finish_surfaces(layout);
    expect(filled().map(p=>p.part)).toEqual([code(high?"87552":"4865b")]);
    expect(has_stud(filled()[0],1,2)).toBe(high);
  }
});

test("conical tips, round tiles and vent grilles use exposed footprints",()=>{
  const {layout,place}=blank();
  const tip=place("3005",1,1,1,black,165);
  const cap=place("3070b",4,4,1);
  const grille=place("3069b",2,1,1);
  place("3005",4,1,1);
  finish_surfaces(layout);
  expect(cap.part).toBe(code("98138"));
  expect(grille.part).toBe(code("2412b"));
  expect(tip.part).not.toBe(code("59900")); // Its side is against the grille.
  const empty=blank();
  const point=empty.place("3005",2,2,1,black,165);
  finish_surfaces(empty.layout);
  expect(point.part).toBe(code("59900"));
});
