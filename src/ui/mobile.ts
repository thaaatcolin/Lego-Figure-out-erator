import type { DesignParameters } from "../core/types";

const icons: Record<string, string> = {
  files: "M3 19V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z M3 10h18",
  edit: "M15 5l4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15Z",
  settings: "M3 6h3m5 0h10M3 12h10m5 0h3M3 18h3m5 0h10 M6 6a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0 M13 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0 M6 18a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0",
  info: "M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M12 11v5m0-9v.5",
  download: "M12 3v12M7 10l5 5 5-5M4 15v5h16v-5",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  close: "M6 6l12 12M18 6L6 18",
  back: "M15 5l-7 7 7 7",
  fit: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  source: "M12 2l9 5v10l-9 5-9-5V7Z M3 7l9 5 9-5M12 12v10",
  model: "M2 9h20v10H2zM5 9V5h5v4m4 0V5h5v4",
  compare: "M12 2v20M8 5H3v14h5M16 5h5v14h-5",
  steps: "M2 20v-6h6V8h6V3h7v17Z",
  film: "M4 4h16v16H4ZM10 8l6 4-6 4Z",
  parts: "M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5",
  paint: "M4 4h14v6H4zM18 7h3v6h-9v3m-1 0h2v5h-2z",
  size: "M3 14L14 3l7 7-11 11-7-7Zm4-4 3 3m0-6 2 2m1-5 3 3",
  layers: "M12 2l10 5-10 5L2 7Z M2 12l10 5 10-5M2 17l10 5 10-5",
  motion: "M3 19h18M7 19l4-10a3 3 0 1 0-4-4m4 0h6l3 3-3 3M5 19v-3h8v3",
};

function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", icons[name]);
  svg.append(path);
  return svg;
}

function node(id: string): HTMLElement {
  return document.getElementById(id)!;
}

type MenuState = {
  view: string;
  file?: string;
  picture: boolean;
  pieces?: number;
  cost?: number;
  pending: boolean;
  cancel: boolean;
  running: boolean;
  selection: string;
  materials: number;
  settings: DesignParameters;
};

const edit_titles: Record<string, string> = { paint: "Edit source", components: "Edit source", orientation: "Edit source", bricks: "Edit build" };
const tab_labels: Record<string, string> = { source: "Source", model: "Bricks", compare: "Compare", steps: "Steps", film: "Video", parts: "Parts" };

/** The same form, controls and footer serve both layouts. Only their container changes.
 * A panel is non-modal so a selection can be edited directly on the remaining canvas. */
export function setup_mobile(state: () => MenuState, view: (next: "model" | "source") => void, fit: () => void) {
  const narrow = matchMedia("(max-width: 860px), (max-width: 1024px) and (max-height: 540px)");
  const html = document.documentElement;
  const panel = node("mobile_panel");
  const scroll = node("mobile_scroll");
  const form = node("controls");
  const footer = document.querySelector("footer")!;
  const nav = document.querySelector("nav")!;
  const bar = node("generate_bar");
  const quick = ["clear_face_selection", "undo_paint", "clear_bricks", "undo_bricks"].map(id => {
    const button = node(id);
    const location = document.createComment(id);
    button.before(location);
    return { button, location };
  });
  const titles: Record<string, string> = { ...edit_titles, files: "Files", settings: "Settings", info: "Details", export: "Save and export" };
  const tools = { files: "files", edit: "paint", options: "settings", size: "size", info: "info", export: "export" };
  let opener: HTMLElement | undefined;

  for (const button of document.querySelectorAll<HTMLElement>("[data-icon]")) button.prepend(icon(button.dataset.icon!));
  for (const button of nav.querySelectorAll("button")) {
    const key = button.id.slice(4);
    const full = document.createElement("span");
    full.className = "wide_label";
    full.textContent = button.textContent;
    const short = document.createElement("span");
    short.className = "mobile_only";
    short.append(icon(key), tab_labels[key]);
    button.replaceChildren(full, short);
    button.addEventListener("click", () => close());
  }
  for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-setting]")) {
    const key = button.dataset.setting!;
    titles[key] = button.textContent!;
    button.append(document.createElement("small"));
    button.onclick = () => open(key);
  }
  for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-edit]")) {
    button.onclick = () => {
      if (button.dataset.edit === "source") {
        view("source");
        open(state().picture ? "orientation" : "paint");
      } else open(button.dataset.edit!);
    };
  }

  function expand(value: boolean) {
    panel.classList.toggle("expanded", value);
    node("mobile_expand").setAttribute("aria-label", value ? "Shrink panel" : "Expand panel");
  }

  function close() {
    if (panel.hidden) return;
    const restore = panel.contains(document.activeElement);
    panel.hidden = true;
    delete html.dataset.panel;
    expand(false);
    node("mobile_detail").setAttribute("aria-expanded", "false");
    node("mobile_materials").setAttribute("aria-expanded", "false");
    for (const tool of Object.keys(tools)) node("mobile_" + tool).setAttribute("aria-expanded", "false");
    if (restore) opener?.focus({ preventScroll: true });
    opener = undefined;
  }

  function open(key: string, trigger?: HTMLElement) {
    if (!narrow.matches) return;
    const { picture, pieces, view } = state();
    const editing = key in edit_titles;
    const settings = !!panel.querySelector('[data-setting="' + key + '"]');
    const section = key === "orientation" || key === "files" ? "source" : key;
    if (trigger) opener = trigger;
    html.dataset.panel = key;
    panel.hidden = false;
    node("mobile_title").textContent = picture && key === "orientation" ? "Edit picture" :
      key === "info" ? (view === "source" ? "Source details" : "Build details") :
      key === "export" && !pieces ? "Save project" : titles[key];
    node("mobile_settings").hidden = key !== "settings";
    node("mobile_back").hidden = !settings;
    node("mobile_download").hidden = key !== "export";
    node("mobile_editor").hidden = !editing || (picture && key !== "bricks");
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-edit]")) {
      button.hidden = (key === "bricks") !== ["bricks", "source"].includes(button.dataset.edit!);
      button.setAttribute("aria-pressed", String(button.dataset.edit === key));
    }
    for (const tool of Object.keys(tools)) {
      const active = tool === "options" ? settings || key === "settings" : tool === "edit" ? editing : tool === key;
      node("mobile_" + tool).setAttribute("aria-expanded", String(active));
    }
    for (const item of form.querySelectorAll(":scope > section")) item.classList.toggle("active_section", item.id === section + "_section");
    scroll.scrollTop = 0;
    if (key !== "paint") node("mobile_materials").setAttribute("aria-expanded", "false");
    if (!editing || trigger) node("mobile_title").focus({ preventScroll: true });
  }

  for (const [tool, key] of Object.entries(tools)) {
    const button = node("mobile_" + tool);
    button.setAttribute("aria-expanded", "false");
    button.onclick = () => {
      if (button.getAttribute("aria-expanded") === "true") return close();
      if (tool !== "edit") return open(key, button);
      if (state().view === "source") return open(state().picture ? "orientation" : "paint", button);
      if (state().view !== "model") view("model");
      open("bricks", button);
    };
  }

  node("mobile_back").onclick = () => open("settings");
  node("mobile_expand").onclick = () => expand(!panel.classList.contains("expanded"));
  node("mobile_close").onclick = () => close();
  node("mobile_fit").onclick = fit;
  node("mobile_save").onclick = () => node("save_project").click();
  for (const id of ["mobile_materials", "mobile_detail"]) node(id).onclick = (event) => {
    const button = event.currentTarget as HTMLElement;
    const other = id === "mobile_materials" ? "mobile_detail" : "mobile_materials";
    node(other).setAttribute("aria-expanded", "false");
    button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
  };
  node("find_connection").addEventListener("click", () => close());
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && !document.querySelector("dialog[open]")) close();
  });

  // Only the title area responds to swipes. The canvas, sliders and scrollable
  // controls keep their ordinary gestures and all actions also have buttons.
  const handle = node("mobile_handle");
  let firstY: number | undefined;
  handle.onpointerdown = event => {
    if (!event.isPrimary || (event.target as Element).closest("button")) return;
    firstY = event.clientY;
    handle.setPointerCapture(event.pointerId);
  };
  handle.onpointercancel = () => firstY = undefined;
  handle.onpointerup = event => {
    if (firstY === undefined || !event.isPrimary) return;
    const dy = event.clientY - firstY;
    firstY = undefined;
    const canExpand = node("mobile_expand").clientWidth > 0;
    if (dy < -30 && canExpand) expand(true);
    if (dy > 30) canExpand && panel.classList.contains("expanded") ? expand(false) : close();
  };

  function sync() {
    if (!narrow.matches) return;
    const { view, file, picture, pieces, cost, pending, cancel, running, selection, materials, settings: p } = state();
    const source = view === "source";
    const busy = cancel || running;
    const built = pieces !== undefined;
    html.classList.toggle("has_build", built);
    node("mobile_fit").hidden = (source ? picture : view !== "model") || busy;
    node("source_hint").textContent = "Tap a " + (source ? selection : "brick") + " to paint";
    node("file_name").textContent = file?.replace(/^Example: (.)/, (_, first) => first.toUpperCase()) ?? "";
    node("file_name").title = file ?? "";
    const selected = node("material_choices").querySelector('button[aria-pressed="true"]');
    node("mobile_materials").querySelector("span")!.textContent = materials === 1 && selected
      ? selected.textContent
      : materials ? materials + (materials === 1 ? " material selected" : " materials selected") : "Browse materials";
    node("generate").textContent = cancel ? "Cancel" : running ? "Stop" : built ? "Rebuild" : "Generate";
    node("mobile_export").querySelector("span")!.textContent = built ? "Export" : "Save";
    (node("mobile_export") as HTMLButtonElement).disabled = (node("save_project") as HTMLButtonElement).disabled;
    (node("mobile_edit") as HTMLButtonElement).disabled = !file || busy;
    node("export_row").hidden = !built;
    const target = p.sizing === "pieces" ? "Target " + p.target_pieces.toLocaleString("en-US") :
      p.sizing === "cost" ? "Budget $" + p.max_cost : "Dimensions";
    node("mobile_size").querySelector("span")!.textContent = target;
    const bodies = node("stats").querySelector("dd")?.textContent;
    const source_text = !bodies || picture ? "Source details" : bodies + (bodies === "1" ? " body" : " bodies");
    const summary = source || !built ? source_text : pieces.toLocaleString("en-US") + " pcs · ~$" + cost?.toFixed(0);
    const info = node("mobile_info");
    info.querySelector("span")!.textContent = built && pending && !busy ? "Changes pending" : summary;
    const notes = node("notes").childElementCount;
    info.classList.toggle("with_notes", notes > 0);
    info.setAttribute("aria-label", "Details, " + summary + (notes ? ", " + notes + " notes" : ""));
    const labels: Record<string, string> = {
      size: target, pieces: p.piece_style === "bricks" ? "Bricks only" : "Full library",
      colors: { full: "Full", common: "Easy to buy", reduced: "Reduced" }[p.colour_mode], structure: p.hollow ? "Hollow" : "Solid",
      inventory: p.inventory.length ? p.inventory.length + " types" : "Import or edit",
    };
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-setting]")) {
      const key = button.dataset.setting!;
      button.hidden = node(key + "_section").hidden;
      button.querySelector("small")!.textContent = labels[key] ?? "";
    }
  }

  // A floating keyboard may resize only the visual viewport. Leave ordinary
  // page zoom alone and keep the focused field inside its own scroll area.
  function resize() {
    const viewport = window.visualViewport;
    const keyboard = narrow.matches && viewport && viewport.scale === 1 && innerHeight - viewport.height > 90;
    if (keyboard) html.style.setProperty("--usable-height", viewport.height + "px");
    else html.style.removeProperty("--usable-height");
    html.classList.toggle("short_view", !!keyboard && viewport.height < 510);
    if (narrow.matches && document.activeElement?.matches("input,textarea,select")) {
      document.activeElement.scrollIntoView({ block: "nearest" });
    }
  }
  function layout() {
    close();
    html.classList.toggle("mobile", narrow.matches);
    if (narrow.matches) {
      scroll.append(form, footer);
      node("mobile_quick").append(...quick.map(item => item.button));
      node("views").append(node("progress"), node("error"));
      sync();
    } else {
      bar.before(form);
      for (const { button, location } of quick) location.after(button);
      node("views").append(footer);
      node("stage").append(node("progress"), node("error"));
      const { file, view, pieces, cancel, running, selection } = state();
      node("file_name").textContent = file ?? "";
      node("generate").textContent = cancel ? "Cancel import" : running ? "Stop" : pieces ? "Generate again" : "Generate the model";
      node("export_row").hidden = view === "source" || !pieces;
      node("source_hint").textContent = "Click a " + (view === "model" ? "brick" : selection) + " to select it. Then choose its color.";
    }
    resize();
  }
  window.visualViewport?.addEventListener("resize", resize);
  narrow.addEventListener("change", layout);
  layout();
  return {
    close, sync,
    pick() {
      if (!narrow.matches) return false;
      expand(false);
      node("mobile_materials").setAttribute("aria-expanded", "false");
      open(state().view === "source" ? "paint" : "bricks", node("mobile_edit"));
      // Long face filters may put every swatch out of reach. Scroll only the
      // editor, leaving the canvas and category buttons in place.
      const detail = node("mobile_detail").getAttribute("aria-expanded") === "true";
      const picker = node(state().view === "model" ? "brick_picker" : detail ? "detail_controls" : "paint_picker");
      const first = picker.querySelector("button[data-colour]:not([hidden])") ?? picker;
      const area = scroll.getBoundingClientRect();
      if (first.getBoundingClientRect().bottom > area.bottom) {
        const label = node("material_choices").hidden ? node("paint_status") : node("mobile_materials");
        const start = picker.id === "paint_picker" ? label : picker;
        scroll.scrollTop = start.getBoundingClientRect().top - area.top - 4;
      }
      return true;
    },
  };
}
