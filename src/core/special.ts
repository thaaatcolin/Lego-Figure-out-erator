import { colours, parts } from "./catalog";
import type { Layout } from "./layout";
import { empty_cell } from "./types";
import type { Facing, Piece } from "./types";

const by_code = (code: string) => parts.findIndex(p => p.rebrickable === code);
const bow = [by_code("11477"), by_code("15068")];
const glazing = by_code("3823");
const window_frame = by_code("60592");
const low_panel = by_code("4865b");
const tall_panel = by_code("87552");
const arch = by_code("4490");
const corner = by_code("2420");
const wedge = by_code("26601");
const grille = by_code("2412b");
const cone = by_code("59900");
const pairs = new Map([["3005","3062b"], ["3024","6141"], ["3023","35480"], ["3022","4032a"], ["3070b","98138"], ["3068b","14769"]].map(([from,to]) => [by_code(from),by_code(to)]));
const directions = [[1,0],[0,1],[-1,0],[0,-1]];

function piece(part: number, colour: number, x: number, y: number, z: number, size_x: number, size_y: number, facing: number): Piece {
  return { part, colour, x,y,z, size_x, size_y, size_z:parts[part].height, facing:facing as Facing, group:0, mounted_on:-1 };
}

/** Plant an actual 2×4 windscreen only on a matching sloping transparent skin.
 * A full seat, an unobstructed inclined front and clearance for both exposed top studs are required. */
function windscreen(l: Layout, x: number, y: number, z: number, colour: number): boolean {
  if (!l.usable(glazing,colour) || z < 1 || z+6 >= l.nz) return false;
  for (let facing=0; facing<4; facing++) {
    const [dx,dy] = directions[facing];
    const w = dx ? 2 : 4, d = dy ? 2 : 4;
    if (x+w > l.nx || y+d > l.ny) continue;
    let valid = true, hits = 0;
    scan: for (let i=x; i<x+w; i++) for (let j=y; j<y+d; j++) {
      const front = dx ? i === (dx>0 ? x+w-1 : x) : j === (dy>0 ? y+d-1 : y);
      if (!l.is_filled(i,j,z-1) || l.is_filled(i,j,z+6)) { valid = false; break scan; }
      for (let k=0;k<6;k++) {
        const at = l.index_of(i,j,z+k);
        const c = l.cells[at];
        if (l.owner[at] !== -1 || l.is_reserved(i,j,z+k) ||
            c >= 0 && c !== colour || c === empty_cell && (!front || k<2) || front && k>=5 && c!==empty_cell) {
          valid=false; break scan;
        }
        if (c === colour) hits++;
      }
    }
    if (!valid || hits < 16) continue;
    l.add(piece(glazing,colour,x,y,z,w,d,facing));
    return true;
  }
  return false;
}

/** Exact through-opening, bounded on the sides and supported by two studs across the sill. */
function window_at(l: Layout, x: number, y: number, z: number, colour: number): boolean {
  if (z+6>=l.nz || !l.usable(window_frame,colour)) return false;
  for (const along_x of [true,false]) {
    const u = Number(along_x), v=1-u;
    if (x+u >= l.nx || y+v >= l.ny) continue;
    let valid = true;
    for (let k=0;k<6 && valid;k++) {
      if (!l.is_filled(x-u,y-v,z+k) || !l.is_filled(x+2*u,y+2*v,z+k)) valid=false;
      for (let span=0;span<2;span++) {
        const i=x+u*span, j=y+v*span;
        if (!l.is_filled(i,j,z-1) || !l.is_filled(i,j,z+6) || l.is_reserved(i,j,z+k) ||
            l.owner_at(i,j,z+k)!==-1 || l.is_filled(i,j,z+k) || l.is_filled(i+v,j+u,z+k) || l.is_filled(i-v,j-u,z+k)) valid=false;
      }
    }
    if (!valid) continue;
    l.add(piece(window_frame,colour,x,y,z,1+u,1+v,along_x?3:0));
    return true;
  }
  return false;
}

export function place_glazing(l: Layout): void {
  for (let z=Math.max(l.options.base_plates,1);z+6<l.nz;z++) for (let y=0;y<l.ny;y++) for (let x=0;x<l.nx;x++) {
    const at=l.index_of(x,y,z);
    if (l.owner[at]!==-1) continue;
    const colour=l.cells[at];
    if (colour >= 0 && colours[colour].transparent) windscreen(l,x,y,z,colour);
    else if (colour === empty_cell && l.cells[at-l.layer]>=0 && l.is_filled(x,y,z+6)) window_at(l,x,y,z,l.cells[at-l.layer]);
  }
}

/** The high half of a 2/3 bow has a one-plate recess. The lower plate under
 * its high side remains available for the bond and must go on first. */
export function place_bows(l: Layout): void {
  const fits = (x:number,y:number,z:number,dx:number,dy:number,c:number) => {
    const front = l.index_of(x,y,z), rear = l.index_of(x-dx,y-dy,z);
    if (front < 0 || rear < 0 || l.cells[front] !== c || l.cells[rear+l.layer] !== c || l.cells[rear] === empty_cell ||
        l.cells[front-l.layer] === empty_cell || l.cells[front+l.layer] !== empty_cell || l.cells[rear+2*l.layer] !== empty_cell ||
        l.cells[front+2*l.layer] !== empty_cell || l.is_filled(x+dx,y+dy,z)) return false;
    for (const [i,j] of [[x,y],[x-dx,y-dy]]) for (let dz=0;dz<2;dz++) {
      if (l.owner_at(i,j,z+dz)!==-1 || l.is_reserved(i,j,z+dz)) return false;
    }
    const coverage=l.grid.coverage;
    const low = coverage[front]+coverage[front+l.layer];
    const high = coverage[rear]+coverage[rear+l.layer];
    return low > 65 && low <= 345 && high > low+100 && (low !== 255 || high !== 510);
  };
  for (let z=Math.max(1,l.options.base_plates);z+2<l.nz;z++) for (let y=0;y<l.ny;y++) for (let x=0;x<l.nx;x++) {
    const at=l.index_of(x,y,z);
    const c=l.cells[at];
    if (c<0 || l.owner[at]!==-1 || l.cells[at+l.layer]!==empty_cell || !l.usable(bow[0],c)) continue;
    for (let facing=0;facing<4;facing++) {
      const [dx,dy]=directions[facing];
      if (!fits(x,y,z,dx,dy,c)) continue;
      const wide=l.usable(bow[1],c) && fits(x+Math.abs(dy),y+Math.abs(dx),z,dx,dy,c);
      l.add(piece(bow[Number(wide)],c,Math.min(x,x-dx),Math.min(y,y-dy),z,dx||wide?2:1,dy||wide?2:1,facing));
      break;
    }
  }
}

/** Index the missing stud of an L-shaped or cut-corner plate by its quadrant. */
export function cut_corner(p: Piece,x:number,y:number): boolean {
  return x === p.x + Number(p.facing===0 || p.facing===3) && y === p.y + Number(p.facing===0 || p.facing===1);
}

/** Replace two or three coplanar plates by a single three-stud part. The cut corner
 * has no material above or below that could interpenetrate the diagonal edge. */
function corners(l: Layout): void {
  for (let z=l.options.base_plates;z<l.nz;z++) for (let y=0;y+1<l.ny;y++) for (let x=0;x+1<l.nx;x++) {
    const at=l.index_of(x,y,z);
    const first=l.pieces[l.owner[at]];
    if (first && parts[first.part].kind!=="plate") continue;
    const ids=[l.owner[at],l.owner[at+1],l.owner[at+l.nx],l.owner[at+l.nx+1]];
    const hole=ids.indexOf(-1);
    if (hole<0 || ids.lastIndexOf(-1)!==hole) continue;
    if (ids.some((_, i) => l.is_reserved(x + i % 2, y + Math.floor(i / 2), z))) continue;
    const mx=x+hole%2, my=y+Math.floor(hole/2);
    if (l.is_filled(mx,my,z)) continue;
    const group = [...new Set(ids.filter(id=>id>=0))];
    const c=l.pieces[group[0]]!.colour;
    if (!group.every(id=>{
      const p=l.pieces[id]!;
      return parts[p.part].kind==="plate" && p.colour===c && !l.locked.has(id) &&
        p.x>=x && p.y>=y && p.x+p.size_x<=x+2 && p.y+p.size_y<=y+2 && p.mounted_on<0;
    })) continue;
    const partial=l.grid.coverage[l.index_of(mx,my,z)]>20 && !l.is_filled(mx,my,z+1) && !l.is_filled(mx,my,z-1);
    const part=partial && l.usable(wedge,c)?wedge:corner;
    if (!l.usable(part,c)) continue;
    for (const id of group) l.remove(id);
    l.add(piece(part,c,x,y,z,2,2,[2,3,1,0][hole]));
  }
}

/** Footprint-preserving substitutions after connection repair. No mounting point in use may disappear. */
export function finish_surfaces(l: Layout): void {
  corners(l);
  l.pieces.forEach((p,id)=>{
    if (!p || l.locked.has(id) || p.mounted_on>=0 || p.z<l.options.base_plates) return;
    const {kind}=parts[p.part];
    if (kind!=="brick" && kind!=="plate" && kind!=="tile") return;
    const {x,y,z,size_x:w,size_y:d,size_z:h,colour:c}=p;
    if (w*d>4) return;
    const free_top = (i:number,j:number) => l.owner_at(i,j,z+h)<0 && !l.is_filled(i,j,z+h);
    let roof=false, density=0;
    for (let i=x;i<x+w;i++) for (let j=y;j<y+d;j++) {
      if (!free_top(i,j)) roof=true;
      for (let k=z;k<z+h;k++) {
        if (l.is_reserved(i,j,k)) return;
        density+=l.grid.coverage[l.index_of(i,j,k)];
      }
    }
    density/=255*w*d*h;
    const open = directions.map(([dx,dy]) => {
      for (let span=0;span<(dx?d:w);span++) for (let k=z;k<z+h;k++) {
        const i=dx?x+(dx<0?-1:w):x+span, j=dy?y+(dy<0?-1:d):y+span;
        if (l.is_filled(i,j,k)) return false;
      }
      return true;
    });
    const free = open.filter(Boolean).length;
    const face=w>d?(open[3]?3:1):(open[0]?0:2);
    if (kind==="brick" && w*d===3 && z>=2 && l.usable(arch,c)) {
      const centreX=x+Number(w===3), centreY=y+Number(d===3);
      if (l.owner_at(centreX,centreY,z-1)<0 && l.owner_at(centreX,centreY,z-2)<0 &&
          l.owner_at(x,y,z-1)>=0 && l.owner_at(x+w-1,y+d-1,z-1)>=0 && open[face]) {
        p.part=arch;
        return;
      }
    }
    if (kind==="brick" && w*d===2 && open[face] && (colours[c].transparent || density<0.55)) {
      const top = l.owner_at(x,y,z+3);
      const q = l.pieces[top];
      if (q && !l.locked.has(top) && q.x===x && q.y===y && q.size_x===w && q.size_y===d && q.colour===c &&
          parts[q.part].kind==="brick" && q.z===z+3 && l.usable(tall_panel,c)) {
        for (let i=x; i<x+w; i++) for (let j=y; j<y+d; j++) {
          for (let k=z+3; k<z+6; k++) if (l.is_reserved(i,j,k)) return;
        }
        l.remove(top);
        l.remove(id);
        l.add(piece(tall_panel,c,x,y,z,w,d,face));
        return;
      }
      if (!roof && l.usable(low_panel,c)) { p.part=low_panel; p.facing=face; return; }
    }
    if (kind==="tile" && w*d===2 && !roof && free===2 && (open[0]===open[2]) && c>=0 &&
        /Black|Dark Bluish Gray/.test(colours[c].name) && l.usable(grille,c)) {
      p.part=grille;
      return;
    }
    if (w*d===1 && kind==="brick" && free===4 && !roof && density<0.72 && l.usable(cone,c)) {
      p.part=cone;
      return;
    }
    const round=pairs.get(p.part);
    if (round!==undefined && round>=0 && l.usable(round,c) &&
        (free===4 && (density<0.96 || w*d===1) || free===3 && density>0.12 && density<0.76)) p.part=round;
  });
}
