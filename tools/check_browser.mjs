/** Exercise the production workers and downloads. Only bundled examples are used. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { chromium } from "playwright-core";
import { preview } from "vite";
import { check_mobile } from "./check_mobile.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false }, logLevel: "error" });
const address = server.resolvedUrls.local[0];
const errors = [];
let browser;

async function open(url, mobile = false) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1350, height: 865 },
    isMobile: mobile, hasTouch: mobile, locale: "en-US",
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.route(/^https?:/, route => {
    const request = route.request().url();
    if (url === address && request.startsWith(address)) return route.continue();
    if (url === address && request.startsWith("https://fonts.googleapis.com/")) return route.fulfill({ contentType: "text/css", body: "" });
    errors.push("Unexpected network request " + request.slice(0, 100));
    return route.abort();
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready=source]");
  await page.waitForFunction(() => document.querySelector("h1 img")?.naturalWidth > 0);
  return page;
}

async function example(page, key) {
  await page.locator('[data-sample="' + key + '"]').click();
  await page.waitForFunction(() => document.querySelector("#progress").hidden && document.body.dataset.ready === "source");
  assert.equal(await page.locator("#error").innerText(), "");
}

async function download(page, selector) {
  const event = page.waitForEvent("download");
  await page.locator(selector).click();
  const file = await event;
  return readFile(await file.path());
}

async function build(page) {
  await page.locator("#generate").click();
  await page.waitForFunction(() => document.querySelector("#progress").hidden, null, { timeout: 120000 });
  assert.equal(await page.locator("#error").innerText(), "");
  const n = Number(await page.locator("body").getAttribute("data-ready"));
  assert(n > 0);
  const files = unzipSync(await download(page, "#save_package"));
  const rows = strFromU8(files["rebrickable-parts.csv"]).trim().split(/\r?\n/).slice(1);
  const pieces = rows.flatMap(line => {
    const [part, colour, count] = line.split(",");
    return Array(Number(count)).fill(part + "/" + colour);
  });
  const ldraw = strFromU8(files[Object.keys(files).find(k => k.endsWith(".ldr"))]);
  assert.equal(pieces.length, n);
  assert.equal((ldraw.match(/^1 .*\.dat\r?$/gm) ?? []).length, n);
  assert.doesNotMatch(ldraw, /NaN|undefined/);
  console.log(await page.locator("#file_name").innerText(), n, "pieces");
  return { pieces, ldraw };
}

async function vehicle(page) {
  await example(page, "cybertruck");
  const { pieces, ldraw } = await build(page);
  for (const number of ["32019", "86652", "3700", "24316"]) {
    assert.equal(pieces.filter(item => item.startsWith(number + "/")).length, 4, number);
  }
  assert.match(ldraw, / 3823\.dat/);
  assert.match(ldraw, /^1 10375 /m); // Smoked glazing
  assert.match(ldraw, /^1 4 /m); // Rear lamp strip
  await page.locator("#tab_compare").click();
  await page.locator("#compare_mode").selectOption("difference");
  assert.match(await page.locator("#compare_score").innerText(), /Outline/);
  await page.locator("#tab_source").click();
  await page.locator("#components .pick").first().click();
  const selected = page.locator('#material_choices button[aria-pressed="true"]');
  assert.deepEqual(await selected.allTextContents(), ["Stainless Steel"]);
  for (const width of [320, 1350]) {
    await page.setViewportSize({ width, height: 865 });
    await page.waitForSelector(width === 320 ? "html.mobile" : "html:not(.mobile)");
    if (width === 320) {
      await page.locator("#mobile_edit").click();
      await page.locator("#mobile_detail").click();
    }
    await page.locator("#apply_detail").scrollIntoViewIfNeeded();
    assert(await page.locator("#apply_detail").evaluate(button => {
      const box = button.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(button);
      return text.getBoundingClientRect().right < box.right - 4 && box.right <= innerWidth;
    }), "Apply label fits the detail controls at " + width + "px");
  }
  assert.deepEqual(await page.locator("#paint_picker .colour_tabs button").allTextContents(),
    ["All", "Neutral", "Warm", "Cool", "Transparent"]);
  await page.locator("#paint_picker .colour_tabs button").last().click();
  assert.equal(await page.locator("#paint_picker button[data-colour]:visible").count(), 8);
  await page.locator("#organize summary").click();
  await page.locator("#component_name").fill("Body panels");
  await page.locator("#rename_component").click();
  const project = await download(page, "#save_project");
  await example(page, "duck");
  await page.locator("#project_input").setInputFiles({ name: "test.foe", mimeType: "application/octet-stream", buffer: project });
  await page.locator("#components .pick").filter({ hasText: "Body panels" }).waitFor();
  assert.deepEqual(await selected.allTextContents(), ["Stainless Steel"]);
  await page.close();
}

// The exporter uses model coordinates even inside subassemblies. Expand them
// in assembly order so an independently built lid can be checked piece by piece.
function placements(ldraw) {
  const files = new Map();
  let rows;
  for (const line of ldraw.split(/\r?\n/)) {
    if (line.startsWith("0 FILE ")) {
      rows = [];
      files.set(line.slice(7), rows);
    } else if (line.startsWith("1 ")) rows.push(line.split(" "));
  }
  const expand = name => files.get(name).flatMap(row => {
    if (row.at(-1).endsWith(".dat")) return [row];
    assert.equal(row.slice(2, -1).join(" "), "0 0 0 1 0 0 0 1 0 0 0 1");
    return expand(row.at(-1));
  });
  return expand("main.ldr");
}

function normalized(rows) {
  const min = [2, 3, 4].map(i => Math.min(...rows.map(row => Number(row[i]))));
  return rows.map(row => row.map((v, i) => i >= 2 && i <= 4 ? Number(v) - min[i - 2] : v).join(" ")).sort();
}

async function container(page, key) {
  await example(page, key);
  const components = page.locator("#components .pick");
  const names = await components.allTextContents();
  const lid = names.findIndex(name => /lid/i.test(name));
  assert(lid >= 0);
  const isolated = [];
  for (const keepLid of [false, true]) {
    for (let i = 0; i < names.length; i++) {
      if ((i === lid) !== keepLid) await components.nth(i).click();
    }
    await page.locator("#remove_components").click();
    isolated.push(await build(page));
    assert(await page.locator("#lid_controls").isHidden());
    await page.locator("#tab_source").click();
    await page.locator("#restore_components").click();
  }
  const { pieces, ldraw } = await build(page);
  assert.deepEqual(pieces.sort(), isolated.flatMap(part => part.pieces).sort());
  const assembled = placements(ldraw);
  assert.equal(assembled.length, pieces.length);
  for (const part of isolated) {
    assert.deepEqual(normalized(assembled.splice(0, part.pieces.length)), normalized(placements(part.ldraw)));
  }
  await page.locator("#lid_toggle").click();
  assert.equal(await page.locator("#lid_lift").inputValue(), "100");
  await page.locator("#lid_toggle").click();
  assert.equal(await page.locator("#lid_lift").inputValue(), "0");
  await page.locator("#tab_steps").click();
  await page.locator("#step_slider").press("End");
  assert.match(await page.locator("#step_hint").innerText(), /four rim studs/);
  await page.close();
}

try {
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
  await vehicle(await open(address));
  const offline = pathToFileURL("dist/Figure-out-erato.html").href;
  await check_mobile(await open(offline, true));
  for (const key of ["box", "cooler"]) await container(await open(offline), key);
  assert.deepEqual(errors, []);
  console.log("Production website and standalone browser checks passed.");
} finally {
  await browser?.close();
  await server.close();
}
