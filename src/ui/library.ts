import { colours, element_id_of, estimate_unit_cost, is_available, parts } from "../core/catalog";
import { wheel_sets } from "../core/wheel_parts";
import type { BomLine, DesignParameters, PartKind } from "../core/types";

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
type Stock = DesignParameters["inventory"];
const families: [string, PartKind[]][] = [
  ["Wheels and tires", ["tyre","wheel","wheel_axle","wheel_bush"]],
  ["Curves and slopes", ["bow","slope","inverted_slope","cheese_slope"]],
  ["Windows and panels", ["windscreen","window","panel","arch"]],
  ["Round parts", ["round","round_tile","cone","round_brick"]],
  ["Special plates and tiles", ["wedge","corner","grille","side_stud_brick"]],
  ["Technic and joints", ["pin_brick","holed_plate","pin","bush","axle","turntable_base","turntable_top"]],
  ["Bricks", ["brick"]], ["Plates", ["plate"]], ["Tiles", ["tile"]],
];
const tires = [...wheel_sets].sort((a,b) => a.diameter-b.diameter);
const category = (part: number) => families.findIndex(([,kinds]) => kinds.includes(parts[part].kind));

function fit_hint(part: number) {
  const sets = tires.filter(s => [s.tyre,s.wheel,s.axle].includes(part));
  if (sets.length) return sets.map(s => `${s.diameter} mm tire #${parts[s.tyre].bricklink} · rim #${parts[s.wheel].bricklink} · axle #${parts[s.axle].bricklink}`).join("\n");
  switch (parts[part].kind) {
    case "windscreen": return "Fits an exposed sloping area of transparent material on a 2 × 4 seat.";
    case "window": return "Frames a two-stud opening between a sill and a lintel.";
    case "arch": return "Bridges a narrow opening with support on both ends.";
    case "pin_brick": return "Supports a Technic axle or pin, including each wheel bearing.";
    case "panel": return "For thin walls or panels in transparent colors.";
    case "bow": return "Follows a curved step with clearance for the recessed underside.";
    case "wheel_bush": return "Spaces the small rim #18976 on a stopped axle.";
    case "tile": return "Covers exposed studs and forms smooth seats under removable lids.";
    case "side_stud_brick": return "Holds tiles on the side of a wall.";
    default: return category(part) === 5 ? "Used for moving joints where the axis, load and clearance allow." : "";
  }
}

function link(label: string, url: string) {
  const a = document.createElement("a");
  a.textContent = label;
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

/** The same catalog, price estimates, availability and local renderer as the builder.
 * The external references are ordinary links, never fetched while browsing. */
export function setup_library(
  icon: (part: number, colour: number) => HTMLImageElement,
  stock: () => Stock,
  save: (items: Stock) => void,
  bill: () => BomLine[],
) {
  get<HTMLSelectElement>("preferred_tyre").replaceChildren(new Option("Automatic · closest fit",""),
    ...tires.map(s => new Option(`${s.diameter} mm · #${parts[s.tyre].bricklink}`, parts[s.tyre].rebrickable)));
  const dialog = get<HTMLDialogElement>("library");
  const search = get<HTMLInputElement>("library_search");
  const family = get<HTMLSelectElement>("library_family");
  const scope = get<HTMLSelectElement>("library_scope");
  const matches = get("library_matches");
  const status = get("library_status");
  const colour = get<HTMLSelectElement>("part_color");
  const count = get<HTMLInputElement>("part_count");
  family.replaceChildren(new Option("All categories",""),...families.map(([name],i) => new Option(name,String(i))));
  let selected = -1;
  const purchased = (p: number, c: number) => stock().find(([id,tint]) => id===p && tint===c)?.[2] ?? 0;
  const needed = (p: number, c: number) => bill().find(r => r.part===p && r.colour===c)?.quantity ?? 0;
  const amount = (p: number, c: number) => scope.value === "collection" ? purchased(p,c) : needed(p,c);
  const options = parts.map((_,p) => colours.flatMap((_,c) => is_available(p,c) ? [c] : []));
  function details() {
    const c = Number(colour.value);
    const element = element_id_of(selected,c);
    const price = estimate_unit_cost(selected,c).toFixed(2);
    get("part_view").replaceChildren(icon(selected,c));
    count.value = String(purchased(selected,c));
    get("part_info").textContent = [needed(selected,c) + " in build", "$" + price + " est. each", element ? "Element " + element : ""].filter(Boolean).join(" · ");
  }
  function choose(p: number) {
    const keep = selected === p ? colour.value : "";
    selected = p;
    get("part_detail").hidden = p < 0;
    if (p < 0) return;
    const entry = parts[p];
    for (const button of matches.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.value === String(p)));
    get("part_name").textContent = entry.name;
    get("part_fit").textContent = fit_hint(p);
    get("part_links").replaceChildren(
      link("BrickLink #" + entry.bricklink, "https://www.bricklink.com/v2/catalog/catalogitem.page?P=" + encodeURIComponent(entry.bricklink)),
      " · ", link("Rebrickable #" + entry.rebrickable,"https://rebrickable.com/parts/" + encodeURIComponent(entry.rebrickable) + "/"));
    const choices = [...options[p]].sort((a,b) => amount(p,b)-amount(p,a) || colours[a].name.localeCompare(colours[b].name));
    colour.replaceChildren(...choices.map(c => {
      const owned = purchased(p,c);
      return new Option(colours[c].name + (owned ? " · " + owned + " owned" : ""),String(c));
    }));
    if (keep) colour.value = keep;
    else if (!amount(p,choices[0])) {
      const example = choices.find(c => colours[c].name === (entry.kind === "tyre" ? "Black" : "Light Bluish Gray"));
      if (example !== undefined) colour.value = String(example);
    }
    details();
  }
  function list(reset = true) {
    const terms = search.value.toLowerCase().replaceAll("#","").replaceAll("×","x").trim().split(/\s+/);
    const ids = parts.flatMap((part,p) => {
      const group = category(p);
      const name = [part.name,part.bricklink,part.rebrickable,part.ldraw,part.kind].join(" ").toLowerCase().replaceAll("tyre","tire");
      if (!terms.every(word => name.includes(word.replaceAll("tyre","tire").replace(/^(tire|wheel|brick|plate|tile|window)s$/,"$1")))) return [];
      if (family.value && Number(family.value) !== group) return [];
      if (scope.value !== "all" && !options[p].some(c => amount(p,c))) return [];
      return [p];
    }).sort((a,b) => category(a)-category(b) || a-b);
    matches.replaceChildren(...ids.map(p => {
      const b = document.createElement("button");
      b.type = "button";
      b.value = String(p);
      const code = document.createElement("strong");
      code.textContent = "#" + parts[p].bricklink;
      const text = document.createElement("span");
      text.textContent = parts[p].name;
      b.append(code,text);
      b.onclick = () => choose(p);
      return b;
    }));
    if (reset) matches.scrollTop = 0;
    choose(!reset && ids.includes(selected) ? selected : ids[0] ?? -1);
    status.textContent = ids.length ? `${ids.length} of ${parts.length} designs · Choose a part to see colors and edit your collection.` :
      "No parts match. Try another category or choose All parts.";
  }
  function update() {
    if (!count.reportValidity() || !Number.isInteger(count.valueAsNumber) || selected < 0) return;
    const c = Number(colour.value);
    const q = count.valueAsNumber;
    const items = stock().filter(([p,tint]) => p !== selected || tint !== c);
    if (q) items.push([selected,c,q]);
    save(items);
    const message = `Saved ${q} × #${parts[selected].bricklink} in ${colours[c].name}. Save the project to keep your collection.`;
    list(false);
    status.textContent = message;
  }
  function open(collection: boolean) {
    search.value = family.value = "";
    scope.value = collection && stock().length ? "collection" : "all";
    list();
    dialog.showModal();
    // Don't cover the parts list with the on-screen keyboard on entry.
    if (!document.documentElement.classList.contains("mobile")) search.focus();
  }
  get("open_library").onclick = () => open(false);
  get("edit_stock").onclick = () => open(true);
  get("close_library").onclick = () => dialog.close();
  search.oninput = family.onchange = scope.onchange = () => list();
  colour.onchange = details;
  count.required = true;
  count.onkeydown = event => { if (event.key === "Enter") update(); };
  get("update_count").onclick = update;
}
