import assert from "node:assert/strict";

// Use touch input throughout. Mouse clicks miss the second click a phone can
// deliver to a control that appeared under the finger during pointerup.
export async function check_mobile(page) {
  const tap = selector => page.locator(selector).tap();
  const panel = () => page.locator("html").getAttribute("data-panel");
  const fits = async (selector, minHeight = 44) => {
    const bounds = await page.locator(selector).boundingBox();
    const { width, height } = page.viewportSize();
    assert(bounds && bounds.height >= minHeight && bounds.x >= 0 && bounds.y >= 0 &&
      bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1, selector + " fits the screen");
  };
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.body.scrollHeight <= innerHeight && !scrollY));
    for (const selector of ["#mobile_files", "#mobile_edit", "#mobile_options", "#generate"]) await fits(selector);
  };

  assert(await page.locator("nav").isHidden());
  await tap("#mobile_files");
  await tap('[data-sample="cybertruck"]');
  await page.waitForFunction(() => document.querySelector("#file_name").textContent === "Cybertruck");
  await fits("#canvas", 500);

  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...points) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
  });
  await touch("touchStart", [195, 400]);
  await touch("touchMove", [265, 400]);
  await touch("touchMove", [195, 400]);
  await touch("touchEnd");
  await touch("touchStart", [150, 390], [240, 390]);
  await touch("touchMove", [117, 390], [273, 390]);
  await touch("touchEnd");
  assert.equal(await panel(), null);
  await tap("#mobile_fit");
  await page.touchscreen.tap(195, 406);
  assert.equal(await panel(), "paint");
  assert.match(await page.locator("#mobile_materials").innerText(), /Stainless Steel/);
  await fits("#canvas", 230);
  await tap("#paint_picker button[title=Red]");
  assert.equal(await page.locator("#undo_paint").isEnabled(), true);
  await tap("#undo_paint");

  await resize(320, 568);
  await tap("#mobile_close");
  await page.touchscreen.tap(160, 258);
  await fits("#mobile_detail");
  await tap("#mobile_detail");
  await fits("#apply_detail");
  await tap("#apply_detail");
  assert.match(await page.locator("#detail_status").innerText(), /preserved/);
  await tap("#undo_paint");
  assert(await page.locator("#detail_status").isHidden());
  await tap("#mobile_options");
  await tap('[data-setting="pieces"]');
  await tap("#open_library");
  await page.locator("#library[open]").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), "close_library");
  await tap("#close_library");
  await tap("#mobile_back");
  await tap('[data-setting="size"]');
  await page.locator("#target_pieces").fill("480");
  await resize(844, 390);
  assert.equal(await panel(), "size");
  assert.equal(await page.locator("#target_pieces").inputValue(), "480");
  await fits("#canvas", 160);
  await tap("#generate");
  await page.waitForFunction(() => +document.body.dataset.ready > 0, null, { timeout: 120000 });
  assert.equal(await panel(), null);
  await resize(320, 568);
  for (const key of ["source", "model", "compare", "steps", "film", "parts"]) {
    await fits("#tab_" + key);
    await tap("#tab_" + key);
    assert.equal(await page.locator("#tab_" + key).getAttribute("aria-selected"), "true");
    if (key === "steps") {
      await fits("#step_back");
      await fits("#step_next");
      await tap("#step_next");
      assert.equal(await page.locator("#step_slider").inputValue(), "2");
    }
  }
  await tap("#mobile_export");
  const download = page.waitForEvent("download");
  await tap("#mobile_save");
  assert.match((await download).suggestedFilename(), /\.foe$/);
  await page.keyboard.press("Escape");
  assert.equal(await panel(), null);
  await tap("#mobile_files");
  await page.locator("#file_input").setInputFiles({
    name: "broken.step", mimeType: "application/step", buffer: Buffer.from("invalid"),
  });
  await page.locator("#error").waitFor();
  await tap('[data-sample="heart"]');
  assert(await page.locator("#error").isHidden());
  await tap("#mobile_edit");
  await fits("#source_picture", 100);
  assert(await page.locator("#image_options").isVisible());
  assert(await page.locator("#scene_options").isHidden());
  await page.close();
  console.log("Touch gestures, editing, rotation, generation, six views and project download passed.");
}
