import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
import JSZip from "jszip";
import { buildStylesheet } from "../styles-build.mjs";
import { epubBuild } from "../epub-build.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "pager-epub-browser-"));
const zip = new JSZip();
zip.file("mimetype", "application/epub+zip");
zip.file("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
zip.file("book.opf", '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">test</dc:identifier><dc:title>测试</dc:title><dc:language>zh</dc:language><meta property="dcterms:modified">2026-11-02T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="figure" href="maps/map.svg" media-type="image/svg+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>');
zip.file("nav.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="a.xhtml">第一章</a><ol><li><a href="a.xhtml#p30">第一节</a></li></ol></li><li><a href="b.xhtml">第二章</a></li></ol></nav></body></html>');
zip.file("maps/map.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="450" height="180"><rect width="450" height="180" fill="navy"/><circle cx="185" cy="70" r="40" fill="orange"/></svg>');
for (const chapter of ["a", "b"]) zip.file(`${chapter}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${chapter}</title><script>document.body.dataset.executed = "yes";</script><style>body { margin: 80px; } p { font-size: 14px; font-family: monospace !important; }</style></head><body><h1>${chapter}</h1>${Array.from({ length: 100 }, (_, i) => `<p id="p${i}"><span style="font-family: monospace">段落 ${chapter}-${i}：这是一段测试文字，用来验证横屏分页、字号、边距、稳定的位置和章节跳转。${"翻到下一屏仍然可以继续阅读。".repeat(5)}</span></p>${chapter === "b" && i === 65 ? '<figure><img id="map" alt="测试地图" src="maps/map.svg" /><figcaption>地图</figcaption></figure>' : ""}`).join("")}</body></html>`);
const fixture = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
await build({ plugins: [epubBuild], entryPoints: ["tests/browser/epub-harness.ts"], bundle: true, outfile: path.join(directory, "test.js"), platform: "browser", format: "iife", alias: { obsidian: path.resolve("tests/browser/obsidian-stub.ts") } });
const script = await readFile(path.join(directory, "test.js"));
const css = await buildStylesheet();
const server = http.createServer((request, response) => {
  if (request.url === "/test.js") { response.setHeader("Content-Type", "text/javascript"); response.end(script); }
  else if (request.url === "/styles.css") { response.setHeader("Content-Type", "text/css"); response.end(css); }
  else if (request.url === "/fixture.epub") response.end(fixture);
  else response.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/><link rel="stylesheet" href="/styles.css"/><style>:root{--background-primary:#fff;--background-primary-alt:#eee;--text-normal:#222;--background-modifier-border:#ccc;--text-muted:#666}body{margin:0}#host,.view-content{height:100dvh;width:100%;}button{cursor:pointer}</style></head><body><div id="host"></div><script src="/test.js"></script></body></html>');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PAGER_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  const errors = [];
  const externalRequests = [];
  const origin = `http://127.0.0.1:${server.address().port}`;
  // Native bars are outside the DOM in Obsidian 1.16. The host reads body state.
  const phone = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  phone.on("pageerror", (error) => errors.push(error.message));
  await phone.goto(origin);
  await phone.evaluate(async () => {
    const h = window.harness;
    h.mobile();
    document.body.classList.add("is-phone", "has-native-chrome");
    document.body.style.setProperty("--native-toolbar-clearance", "76px");
    const plugin = await h.initializePlugin();
    plugin.app.workspace.getLeavesOfType = type => type === h.view.getViewType() ? [{ view: h.view }] : [];
    h.view.plugin.syncFocusMode = () => plugin.syncFocusMode();
    h.view.contentEl.style.height = "100%";
    await h.open();
  });
  await phone.waitForFunction(() => window.harness.view.ready && !window.harness.view.reformatting);
  const nativeViewport = phone.locator(".epub-pager-viewport");
  const bottom = locator => locator.evaluate(el => el.getBoundingClientRect().bottom);
  const hiddenNav = page => page.evaluate(() => document.body.classList.contains("is-hidden-nav"));
  await phone.getByLabel("展开阅读设置", { exact: true }).tap();
  assert.ok(await bottom(phone.locator(".epub-pager-panel")) <= 776, "native buttons must not obscure fonts");
  await phone.getByLabel("进入专注模式", { exact: true }).tap();
  assert.equal(await hiddenNav(phone), true);
  await phone.waitForFunction(() => document.querySelector(".epub-pager-viewport").getBoundingClientRect().bottom === 852);
  await phone.evaluate(() => document.body.classList.remove("is-hidden-nav"));
  assert.equal(await hiddenNav(phone), true, "a native tap cannot reveal controls over focus mode");
  await phone.evaluate(() => window.harness.pause());
  assert.equal(await hiddenNav(phone), false, "leaving the reader restores navigation");
  await phone.evaluate(() => window.harness.resume());
  assert.equal(await hiddenNav(phone), true);
  await phone.setViewportSize({ width: 852, height: 393 });
  await phone.waitForFunction(() => document.querySelector(".epub-pager-viewport").getBoundingClientRect().bottom === 393);
  await phone.getByLabel("退出专注模式", { exact: true }).tap();
  assert.equal(await hiddenNav(phone), false);
  await phone.waitForFunction(() => document.querySelector(".epub-pager-viewport").getBoundingClientRect().bottom === 317);
  await phone.evaluate(() => {
    document.body.style.setProperty("--native-toolbar-clearance", "60px");
    document.querySelector("#host").style.height = "373px";
  });
  await phone.waitForFunction(() => document.querySelector(".epub-pager-viewport").getBoundingClientRect().bottom === 333);
  await phone.evaluate(() => document.body.classList.add("is-hidden-nav"));
  await phone.getByLabel("进入专注模式", { exact: true }).tap();
  await phone.getByLabel("退出专注模式", { exact: true }).tap();
  assert.equal(await hiddenNav(phone), true, "leave an already hidden native bar alone");
  await phone.evaluate(() => document.body.classList.remove("has-native-chrome", "is-hidden-nav"));
  await phone.getByLabel("进入专注模式", { exact: true }).tap();
  assert.equal(await hiddenNav(phone), false, "legacy controls stay on the CSS path");
  assert.equal(await bottom(nativeViewport), 373);
  await phone.close();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin) externalRequests.push(url.href);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(async () => {
    document.querySelector("#host").hidden = true;
    await window.harness.open();
  });
  assert.equal(await page.locator("iframe").count(), 0, "a hidden reader must not start at zero size");
  await page.locator("#host").evaluate((host) => { host.hidden = false; });
  await page.waitForFunction(() => window.harness.view.ready && !window.harness.view.reformatting, undefined, { timeout: 20000 });
  assert.equal(await page.evaluate(() => window.harness.view.toc.length), 3);
  assert.equal(await page.locator("iframe").count(), 1);
  const frame = page.locator("iframe");
  assert.equal(await frame.getAttribute("sandbox"), "allow-same-origin");
  assert.equal(await frame.evaluate((element) => element.contentDocument.body.dataset.executed), undefined);
  // The first relocation can arrive after rendition.display() resolves.
  await page.waitForFunction(() => !!window.harness.view.location?.cfi && !window.harness.view.reformatting,
    undefined, { timeout: 5000 });
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = await page.evaluate(() => {
      const view = window.harness.view;
      view.turn(1);
      return view.location.cfi;
    });
    await page.waitForFunction((cfi) => window.harness.view.location.cfi !== cfi && !window.harness.view.moving, before, { timeout: 2500 });
    if (await page.evaluate(() => window.harness.view.location.percentage > 0)) break;
  }
  assert.ok(await page.evaluate(() => window.harness.view.location.percentage > 0));
  await page.evaluate(() => window.harness.view.flushProgress());
  const saved = await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).progress.epub);
  assert.ok(saved.cfi.startsWith("epubcfi("));
  const savedProgress = await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).progress);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => !window.harness.view.reformatting && window.harness.view.rendition._layout.divisor === 2);
  await page.locator('[aria-label="展开阅读设置"]').click();
  await page.locator('[aria-label="单栏"]').click();
  await page.waitForFunction(() => !window.harness.view.reformatting && window.harness.view.rendition._layout.divisor === 1);
  assert.ok(await page.locator(".epub-pager-area").evaluate((element) => element.clientWidth <= 720), "single page keeps book-like line lengths on wide screens");
  await page.locator('[aria-label="双栏"]').click();
  await page.waitForFunction(() => !window.harness.view.reformatting && window.harness.view.rendition._layout.divisor === 2);
  await page.locator('[aria-label="双栏中缝"]').evaluate((slider) => { slider.value = "80"; slider.dispatchEvent(new Event("input")); });
  await page.waitForFunction(() => !window.harness.view.reformatting && window.harness.view.rendition._layout.gap === 80);
  const gap = await page.evaluate(() => { const frame = document.querySelector("iframe"); return frame.contentWindow.getComputedStyle(frame.contentDocument.body).columnGap; });
  assert.equal(gap, "80px", "double layout uses the actual requested column gap");
  assert.deepEqual(await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).progress), savedProgress, "column switches never advance synced progress");
  await page.locator('[aria-label="自动"]').click();
  await page.waitForFunction(() => !window.harness.view.reformatting);
  await page.locator('[aria-label="展开阅读设置"]').click();
  await page.screenshot({ path: path.join(directory, "pager-hz-epub-book-spread.png") });
  await page.locator('[aria-label="展开阅读设置"]').click();
  await page.locator('[aria-label="单栏"]').click();
  await page.waitForFunction(() => !window.harness.view.reformatting && window.harness.view.rendition._layout.divisor === 1);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(async () => {
    window.harness.mobile();
    document.querySelector("#host").style.cssText = "position:absolute;top:36px;bottom:0;height:auto";
    window.harness.view.contentEl.style.height = "100%";
    await window.harness.view.onUnloadFile();
    await window.harness.open();
    const toolbar = document.body.createDiv("mobile-navbar");
    toolbar.style.cssText = "position:fixed;inset:auto 0 0;height:56px;z-index:100";
    window.harness.layoutChanged();
  });
  await page.waitForFunction(() => window.harness.view.ready && !window.harness.view.reformatting && window.harness.view.rendition._layout.divisor === 2);
  await page.locator('[aria-label="展开阅读设置"]').click();
  assert.equal(await page.getByRole("group", { name: "页面栏数" }).count(), 0, "mobile hides the desktop layout controls");
  assert.equal(await page.getByLabel("双栏中缝").count(), 0);
  await page.getByRole("button", { name: "打开 Pager HZ 设置", exact: true }).tap();
  assert.deepEqual(await page.evaluate(() => window.harness.settingEvents), ["open", "pdf-pager-hz"]);
  assert.equal(await page.locator(".epub-pager-panel").isVisible(), false);
  await page.locator('[aria-label="展开阅读设置"]').tap();
  const focus = page.getByRole("button", { name: "进入专注模式" });
  await focus.tap();
  assert.equal(await page.getByRole("button", { name: "退出专注模式" }).getAttribute("data-icon"), "minimize-2");
  await page.getByRole("button", { name: "退出专注模式" }).tap();
  await page.getByRole("button", { name: "目录", exact: true }).tap();
  const chapter = page.locator(".epub-pager-toc-row", { hasText: "第一节" });
  await chapter.getByText(/\d+\.\d+%/).waitFor();
  assert.equal(await chapter.evaluate((row) => row.style.getPropertyValue("--epub-toc-indent")), "12px");
  assert.equal(await chapter.locator(".epub-pager-toc-dot").count(), 1);
  assert.equal(await chapter.evaluate((row) => getComputedStyle(row).borderRadius), "0px");
  await page.getByLabel("搜索章节").fill("第二章");
  assert.equal(await page.locator(".epub-pager-toc-row:visible").count(), 1);
  await page.evaluate(() => document.querySelector(".epub-pager-toc-list").parentElement.remove());
  for (const [label, value] of [["顶部留白", "16"], ["底部留白", "8"]]) {
    await page.getByLabel(label, { exact: true }).evaluate((slider, value) => {
      slider.value = value;
      slider.dispatchEvent(new Event("input"));
    }, value);
  }
  const marginTop = page.getByLabel("顶部留白", { exact: true });
  await marginTop.evaluate((slider) => { slider.value = "0"; slider.dispatchEvent(new Event("input")); });
  assert.equal((await page.locator(".epub-pager-area").boundingBox()).y, 36, "zero inner top margin reaches the native leaf");
  await marginTop.evaluate((slider) => { slider.value = "16"; slider.dispatchEvent(new Event("input")); });
  const positioned = await page.locator(".epub-pager-area").boundingBox();
  assert.equal(positioned.y, 52, "the top margin is added to the native leaf origin");
  const toolbar = page.locator(".mobile-navbar");
  const toolbarTop = (await toolbar.boundingBox()).y;
  for (const selector of [".epub-pager-area", ".epub-pager-panel"]) {
    const bounds = await page.locator(selector).boundingBox();
    assert.ok(bounds.y + bounds.height <= toolbarTop, "the toolbar cannot overlap the EPUB page or settings");
  }
  await page.locator('[aria-label="展开阅读设置"]').click();
  const status = page.getByRole("button", { name: "展开阅读设置" });
  const start = await status.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start.x + start.width / 2, y: start.y + start.height / 2 }] });
  await page.waitForFunction(() => document.querySelector(".epub-pager-controls.is-dragging"));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200, y: 382 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const rail = await page.locator(".epub-pager-controls").boundingBox();
  assert.equal(await page.locator(".epub-pager-controls.is-horizontal").count(), 1);
  assert.ok(rail.x < start.x - 100 && rail.y + rail.height <= toolbarTop, "long press moves the rail and keeps it above the toolbar");
  assert.equal(await status.getAttribute("aria-expanded"), "false", "dragging does not open settings");
  await status.tap();
  assert.equal(await status.getAttribute("aria-expanded"), "true", "a tap still opens settings after dragging");
  const grip = page.locator(".pager-panel-grip");
  const handle = await grip.boundingBox();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: handle.x + 50, y: handle.y + 16 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 90, y: 65 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.equal(await page.locator(".epub-pager-panel.is-placed").count(), 1);
  await page.getByRole("button", { name: "关闭阅读设置" }).tap();
  const topStart = await status.boundingBox();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: topStart.x + topStart.width / 2, y: topStart.y + topStart.height / 2 }] });
  await page.waitForFunction(() => document.querySelector(".epub-pager-controls.is-dragging"));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 150, y: 38 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.equal((await status.locator("..").boundingBox()).y, 36, "the rail can reach the top of the reading surface");
  await toolbar.evaluate((element) => {
    element.hidden = true;
    document.querySelector("#host").style.top = "56px";
  });
  await page.waitForFunction(() => {
    const viewport = document.querySelector(".epub-pager-viewport").getBoundingClientRect();
    return viewport.top === 36 && viewport.bottom === 390;
  });
  const expanded = await page.locator(".epub-pager-area").boundingBox();
  assert.equal(expanded.y, positioned.y, "toolbar collapse does not move the top margin");
  assert.equal(expanded.height - positioned.height, 56);
  await toolbar.evaluate((element) => {
    element.hidden = false;
    element.className = "mobile-toolbar";
    const wrap = document.body.createDiv();
    wrap.append(element);
    element.style.position = "absolute";
    wrap.style.cssText = "position:fixed;inset:auto 0 0;height:56px;z-index:100";
    window.harness.layoutChanged();
  });
  await page.waitForFunction(() => document.querySelector(".epub-pager-area").getBoundingClientRect().bottom === 326);
  await page.locator(".mobile-toolbar").evaluate((element) => { element.parentElement.style.transform = "translateY(-140px)"; });
  await page.waitForFunction(() => document.querySelector(".epub-pager-area").getBoundingClientRect().bottom === 382);
  await page.locator(".mobile-toolbar").evaluate((element) => element.parentElement.remove());
  await page.evaluate(() => window.harness.layoutChanged());
  await page.waitForFunction(() => !window.harness.view.reformatting);
  await page.screenshot({ path: path.join(directory, "pager-hz-epub-mobile-spread.png") });
  await page.evaluate(() => {
    const host = document.querySelector("#host");
    const header = host.createDiv("view-header");
    header.style.cssText = "position:absolute;inset:0 0 auto;height:36px";
    host.prepend(header);
    window.harness.view.contentEl.style.position = "relative";
    window.harness.view.contentEl.style.top = "54px";
    const top = document.querySelector('[aria-label="顶部留白"]');
    top.value = "0";
    top.dispatchEvent(new Event("input"));
  });
  await page.waitForFunction(() => {
    const header = document.querySelector(".view-header").getBoundingClientRect();
    return Math.abs(document.querySelector(".epub-pager-area").getBoundingClientRect().top - header.bottom) < 1;
  }, null, { timeout: 5000 });
  await page.evaluate(() => { document.querySelector(".view-header").style.opacity = "0"; });
  await page.waitForFunction(() => {
    const top = document.querySelector("#host").getBoundingClientRect().top;
    return Math.abs(document.querySelector(".epub-pager-area").getBoundingClientRect().top - top) < 1
      && Math.abs(document.querySelector(".pager-reader-rail").getBoundingClientRect().top - top) < 1;
  }, null, { timeout: 5000 });
  await page.evaluate(() => {
    document.querySelector(".view-header").remove();
    window.harness.view.contentEl.style.top = "";
  });
  await page.evaluate(() => { document.querySelector("#host").style.cssText = ""; window.harness.view.contentEl.style.height = ""; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => window.harness.view.rendition._layout.divisor), 1, "portrait falls back to one column");
  assert.equal(await page.evaluate(() => window.harness.view.preferences.spread), "single", "mobile does not overwrite a saved desktop layout choice");
  await page.evaluate(() => { const slider = document.querySelector('[aria-label="字号"]'); slider.value = "28"; slider.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(800);
  const fontSize = await page.evaluate(() => {
    const frame = document.querySelector("iframe");
    return frame.contentWindow.getComputedStyle(frame.contentDocument.querySelector("p")).fontSize;
  });
  assert.equal(fontSize, "28px", "font slider changes actual book typography");
  const family = () => page.locator("iframe").evaluate((frame) => frame.contentWindow.getComputedStyle(frame.contentDocument.querySelector("p span")).fontFamily);
  assert.match(await family(), /Songti/);
  await status.tap();
  await page.getByRole("button", { name: "黑体类" }).tap();
  await page.waitForFunction(() => !window.harness.view.reformatting);
  assert.match(await family(), /PingFang/);
  await page.getByRole("button", { name: "原字体" }).tap();
  await page.waitForFunction(() => !window.harness.view.reformatting);
  assert.equal(await family(), "monospace", "original restores the book's font");
  await page.getByRole("button", { name: "关闭阅读设置" }).tap();
  assert.deepEqual(await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).progress.epub), saved, "reflow must not overwrite synced progress");
  const anchorVisible = await page.evaluate((cfi) => {
    const view = window.harness.view;
    const rect = view.rendition.getRange(cfi).getBoundingClientRect();
    const frame = view.area.querySelector("iframe");
    return rect.right >= 0 && rect.left <= frame.clientWidth && rect.bottom >= 0 && rect.top <= frame.clientHeight;
  }, saved.cfi);
  assert.ok(anchorVisible, "the original text anchor remains visible after rotation and font change");
  await page.screenshot({ path: path.join(directory, "pdf-pager-epub-portrait.png") });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(700);
  await page.waitForFunction(() => !window.harness.view.reformatting);
  const readingArea = await page.locator(".epub-pager-area").boundingBox();
  const centerY = readingArea.y + readingArea.height / 2;
  await page.touchscreen.tap(readingArea.x + readingArea.width / 2, centerY);
  assert.equal(await status.getAttribute("aria-expanded"), "true", "center tap opens settings from inside the iframe");
  await page.touchscreen.tap(readingArea.x + readingArea.width / 2, centerY);
  assert.equal(await status.getAttribute("aria-expanded"), "false", "center tap also closes the panel");
  const currentAnchor = () => page.evaluate(() => window.harness.view.location.cfi);
  const waitTurn = (cfi) => page.waitForFunction((before) => window.harness.view.location.cfi !== before && !window.harness.view.moving, cfi);
  const beforeTap = await currentAnchor();
  const word = await page.evaluate(() => {
    const frame = document.querySelector("iframe");
    const documentInBook = frame.contentDocument;
    const outer = document.querySelector(".epub-pager-viewport").getBoundingClientRect();
    const frameBox = frame.getBoundingClientRect();
    const area = document.querySelector(".epub-pager-area").getBoundingClientRect();
    const range = documentInBook.createRange();
    for (const span of documentInBook.querySelectorAll("p span")) {
      const node = span.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) continue;
      for (let index = 0; index < Math.min(node.length, 90); index++) {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const glyph = range.getBoundingClientRect();
        const insetX = glyph.x + glyph.width / 2;
        const insetY = glyph.y + glyph.height / 2;
        const x = frameBox.left + insetX;
        const y = frameBox.top + insetY;
        if (x <= outer.left + outer.width * 0.61 || x >= area.right - 20 || y <= area.top + 10 || y >= area.bottom - 10) continue;
        if (document.elementFromPoint(x, y) !== frame || documentInBook.elementFromPoint(insetX, insetY) !== span) continue;
        for (const type of ["touchstart", "touchend"]) span.addEventListener(type, (event) => event.stopPropagation());
        documentInBook.getSelection().addRange(range);
        return { x, y };
      }
    }
    return null;
  });
  assert.ok(word, "the test must hit a painted EPUB glyph rather than the margin");
  await page.touchscreen.tap(word.x, word.y);
  await page.waitForTimeout(180);
  assert.equal(await currentAnchor(), beforeTap, "a tap with text already selected must not turn");
  await page.locator("iframe").evaluate((frame) => frame.contentDocument.getSelection().removeAllRanges());
  await page.touchscreen.tap(word.x, word.y);
  await waitTurn(beforeTap);
  const afterTap = await currentAnchor();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 295, y: centerY }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 495, y: centerY }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await waitTurn(afterTap);
  await page.touchscreen.tap(readingArea.x + readingArea.width / 2, centerY);
  await page.getByRole("button", { name: "目录", exact: true }).tap();
  await page.locator(".epub-pager-toc-row", { hasText: "第一节" }).tap();
  await page.waitForFunction(() => window.harness.view.location.cfi.includes("[p30]"));
  assert.ok(await page.evaluate(() => {
    const area = document.querySelector(".epub-pager-area").getBoundingClientRect();
    const frame = document.querySelector("iframe");
    const section = frame.contentDocument.getElementById("p30").getBoundingClientRect();
    const offset = frame.getBoundingClientRect();
    return section.left + offset.left < area.right && section.right + offset.left > area.left
      && section.top + offset.top < area.bottom && section.bottom + offset.top > area.top;
  }), "the exact TOC fragment is on the visible spread");
  await page.evaluate(() => window.harness.view.jump("b.xhtml"));
  await page.waitForFunction(() => window.harness.view.location.chapter === "第二章");
  await status.tap();
  await page.getByRole("button", { name: "添加书签", exact: true }).tap();
  const marked = page.getByRole("button", { name: "取消当前书签", exact: true });
  await marked.waitFor();
  assert.equal(await marked.getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).bookmarks.length), 1);
  await page.getByRole("button", { name: "书签列表", exact: true }).tap();
  const bookmarkList = page.locator('[aria-label="书签列表"]').filter({ has: page.locator("time") });
  await bookmarkList.locator("time").waitFor();
  assert.equal(await bookmarkList.locator("input").count(), 0);
  await bookmarkList.locator(".epub-pager-toc-row").tap();
  await page.waitForFunction(() => document.querySelector(".epub-pager-panel").hidden);
  await status.tap();
  await marked.tap();
  await page.getByRole("button", { name: "添加书签", exact: true }).waitFor();
  assert.equal(await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).bookmarks.length), 0);
  await page.getByRole("button", { name: "全书图片", exact: true }).tap();
  const tile = page.getByRole("button", { name: "测试地图", exact: true });
  await tile.waitFor();
  await page.waitForFunction(() => document.querySelector(".epub-pager-image-tile img")?.naturalWidth > 0);
  await tile.tap();
  const figure = page.frameLocator("iframe").locator("#map");
  await figure.waitFor();
  await page.waitForFunction(() => window.harness.view.location.cfi.includes("[map]"));
  await figure.tap();
  const image = page.locator(".epub-pager-image-stage img");
  await image.waitFor();
  const box = await image.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x - 28, y, id: 1 }, { x: x + 28, y, id: 2 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - 80, y, id: 1 }, { x: x + 80, y, id: 2 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForFunction(() => Number(document.querySelector(".epub-pager-image-stage img").style.getPropertyValue("--epub-image-scale")) > 1.5);
  await page.getByRole("button", { name: "关闭图片预览" }).tap();
  await page.waitForTimeout(600);
  const last = await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).progress.epub);
  await page.evaluate(() => window.harness.pause());
  await page.evaluate(() => window.harness.view.onUnloadFile());
  assert.equal(await page.locator("iframe").count(), 0);
  await page.evaluate(() => { window.harness.holdNextIndex(); window.harness.resume(); return window.harness.open(); });
  await page.waitForFunction(() => window.harness.view.ready && !window.harness.view.reformatting);
  assert.equal(await page.evaluate(() => window.harness.view.location.chapter), "第二章");
  assert.deepEqual(await page.evaluate(async () => (await window.harness.store.load("fixture.epub")).progress.epub), last, "reopening never updates the saved timestamp or position");
  await page.waitForFunction(() => window.resumeIndex && window.harness.view.location);
  assert.equal(await page.evaluate(() => window.harness.view.indexReady), false);
  const earlyArea = await page.locator(".epub-pager-area").boundingBox();
  const earlyCfi = await currentAnchor();
  await page.touchscreen.tap(earlyArea.x + earlyArea.width * 0.87, earlyArea.y + earlyArea.height / 2);
  await waitTurn(earlyCfi);
  assert.equal(await page.evaluate(() => window.harness.view.location.estimated), true);
  await page.evaluate(() => window.resumeIndex());
  await page.waitForFunction(() => window.harness.view.indexReady);
  assert.equal(await page.evaluate(() => window.harness.view.location.estimated), undefined);
  await page.screenshot({ path: path.join(directory, "pdf-pager-epub-landscape.png") });
  await page.locator('[aria-label="展开阅读设置"]').click();
  const panel = await page.locator(".epub-pager-panel").boundingBox();
  assert.ok(panel.x >= 0 && panel.y >= 0 && panel.x + panel.width <= 844 && panel.y + panel.height <= 390, "reading controls stay within the landscape viewport");
  assert.equal(await page.getByRole("button", { name: /下载.*宋体/ }).count(), 0);
  await page.getByRole("button", { name: "宋体", exact: true }).tap();
  await page.waitForFunction(() => {
    const doc = document.querySelector("iframe")?.contentDocument;
    return doc && !window.harness.view.reformatting && [...doc.fonts].some((face) => face.family === "Pager HZ Chinese Serif" && face.status === "loaded");
  });
  await page.locator("iframe").evaluate((frame) => {
    const doc = frame.contentDocument;
    const probe = doc.createElement("span");
    probe.id = "chinese-font-probe";
    probe.textContent = "中文宋体测试";
    doc.body.append(probe);
  });
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  function findProbe(node) {
    if (node.attributes?.includes("chinese-font-probe")) return node.nodeId;
    for (const child of [...(node.children ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) {
      const found = findProbe(child);
      if (found) return found;
    }
  }
  const nodeId = findProbe(root);
  assert.ok(nodeId, "the Chinese-only probe exists in the EPUB frame");
  const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
  assert.ok(fonts.some((font) => font.isCustomFont && /Noto Serif CJK SC/.test(font.familyName) && font.glyphCount >= 6), JSON.stringify(fonts));
  await page.evaluate(async () => {
    await window.harness.view.onClose();
    await window.harness.open();
  });
  await page.waitForFunction(() => window.harness.view.ready && window.harness.view.serifFontUrl);
  assert.deepEqual(externalRequests, [], "mobile serif and reopening work without contacting a font server");
  await page.evaluate(async () => {
    await window.harness.view.onUnloadFile();
    await Promise.all([window.harness.open(), window.harness.view.onUnloadFile()]);
  });
  assert.equal(await page.locator("iframe").count(), 0, "a cancelled open cannot resurrect the iframe");
  assert.equal(await page.evaluate(() => window.harness.view.ready), false);
  const pdfDirections = await page.evaluate(() => {
    const surface = document.body.createDiv();
    surface.style.cssText = "position:fixed;inset:0";
    const text = surface.createSpan({ text: "PDF 正文" });
    for (const type of ["touchstart", "touchend"]) text.addEventListener(type, (event) => event.stopPropagation());
    const link = surface.createEl("a", { attr: { href: "#destination" } });
    let enabled = false;
    const directions = [];
    const unbind = window.harness.bindPdfTapPaging(surface, () => enabled, (direction) => directions.push(direction), () => directions.push(0));
    const finger = (target, x, id = 1) => new Touch({ identifier: id, target, clientX: x, clientY: 100 });
    const dispatch = (target, type, touches, changedTouches = touches) => {
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, touches, changedTouches }));
    };
    const tap = (target, x) => {
      const touch = finger(target, x);
      dispatch(target, "touchstart", [touch]);
      dispatch(target, "touchend", [], [touch]);
    };
    tap(text, 100);
    enabled = true;
    tap(text, 100);
    tap(text, 600);
    tap(text, surface.clientWidth / 2);
    tap(text, 10);
    tap(link, 100);
    const touch = finger(text, 100);
    dispatch(text, "touchstart", [touch]);
    dispatch(text, "touchmove", [finger(text, 150)]);
    dispatch(text, "touchend", [], [touch]);
    dispatch(text, "touchstart", [touch]);
    dispatch(text, "touchstart", [touch, finger(text, 150, 2)]);
    dispatch(text, "touchend", [], [touch]);
    dispatch(text, "touchstart", [touch]);
    dispatch(text, "touchcancel", [], [touch]);
    dispatch(text, "touchend", [], [touch]);
    const selection = getSelection();
    selection.selectAllChildren(text);
    tap(text, 100);
    selection.removeAllRanges();
    unbind();
    tap(text, 600);
    surface.remove();
    return directions;
  });
  assert.deepEqual(pdfDirections, [-1, 1, 0], "PDF tap paging respects the setting, gesture edges, links, pans, pinches, cancellations, selection, and teardown");
  await page.evaluate(() => window.harness.mountPdf());
  await page.locator(".pager-reader-status").tap();
  await page.getByRole("button", { name: "调整页面宽度" }).tap();
  assert.equal(await page.getByLabel("PDF 最小显示宽度").count(), 1);
  await page.locator(".pager-reader-panel").getByRole("button", { name: "进入专注模式" }).tap();
  assert.equal(await page.locator(".pager-reader-panel").getByRole("button", { name: "退出专注模式" }).getAttribute("data-icon"), "minimize-2");
  await page.evaluate(() => { window.unmountPdf(); window.harness.mountLog(); });
  await page.setViewportSize({ width: 390, height: 844 });
  const cards = page.locator(".pdf-pager-log-book");
  assert.equal((await cards.nth(0).boundingBox()).x, (await cards.nth(1).boundingBox()).x, "mobile log uses one column");
  const longTitle = cards.first().locator(".pdf-pager-log-book-title");
  assert.ok(await longTitle.evaluate((el) => getComputedStyle(el).whiteSpace === "normal" && el.scrollWidth <= el.clientWidth));
  await longTitle.tap();
  assert.match(await page.evaluate(() => window.openedFromLog[0]), /\.epub$/);
  assert.deepEqual(await page.evaluate(() => window.notices.filter((notice) => notice !== "已添加书签")), [], "reader notices must not hide layout errors");
  assert.deepEqual(errors, []);
  const english = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  english.on("pageerror", (error) => errors.push(error.message));
  await english.goto(`${origin}/?language=en`);
  await english.evaluate(() => {
    const normalize = window.harness.normalizeRecordFolder;
    const fallback = "99_assets/plugin-data/pdf-pager";
    if (normalize(" 99_assets/plugin-data/pdf-pager/ ", fallback) !== "99_assets/plugin-data/pdf-pager") throw Error("Relative path changed");
    if (normalize("", fallback) !== fallback) throw Error("Default folder changed");
    const invalid = ["/Users/name/vault/data", "C:/vault/data", "C:\\vault\\data", "\\\\server\\share", "file:///data", "https://example.com", "~/data", "../data", "data/../elsewhere", "data\\..\\elsewhere"];
    for (const path of invalid) {
      let rejected = false;
      try { normalize(path, fallback); } catch { rejected = true; }
      if (!rejected) throw Error("Absolute or escaping path accepted: " + path);
    }
  });
  await english.evaluate(async () => {
    window.harness.mobile();
    window.englishPlugin = await window.harness.initializePlugin();
    const settings = window.englishPlugin.settingsTabs[0];
    settings.display();
    document.body.append(settings.containerEl);
  });
  const settings = english.locator(".setting-item");
  assert.ok(await settings.count() === 7, "all mobile settings are rendered");
  assert.doesNotMatch(await settings.allTextContents().then((values) => values.join(" ")), /\p{Script=Han}/u);
  assert.ok(await english.getByText("PDF tap-to-turn", { exact: true }).count());
  const commands = await english.evaluate(() => window.englishPlugin.commands.map((command) => [command.id, command.name]));
  assert.equal(commands.find(([id]) => id === "next-page")[1], "PDF: Next screen/page");
  assert.doesNotMatch(commands.flat().join(" "), /\p{Script=Han}/u);
  await english.evaluate(async () => {
    const command = window.englishPlugin.commands.find((command) => command.id === "repair-epub-registration");
    command.callback();
    window.englishPlugin.settingsTabs[0].containerEl.remove();
    await window.harness.open();
  });
  assert.equal(await english.evaluate(() => window.notices[0]), "File recognition cannot be checked in this version. Reload Pager HZ.");
  await english.waitForFunction(() => window.harness.view.ready && !window.harness.view.reformatting);
  await english.getByRole("button", { name: "Open reading settings", exact: true }).tap();
  assert.doesNotMatch(await english.locator(".epub-pager-panel").innerText(), /\p{Script=Han}/u);
  await english.getByRole("button", { name: "Table of contents", exact: true }).tap();
  assert.equal(await english.getByLabel("Search chapters").count(), 1);
  assert.ok(await english.locator(".epub-pager-toc-row", { hasText: "第一章" }).count(), "book chapter titles remain in the book's language");
  // Short CJK labels must get the unused space next to the percentage.
  const tocLayout = await english.locator(".epub-pager-toc-row").nth(1).evaluate((row) => {
    const chapter = row.querySelector(".epub-pager-toc-chapter");
    const label = chapter.lastElementChild;
    const percent = row.querySelector(".epub-pager-toc-percent");
    const lines = (title) => {
      label.textContent = title;
      const range = document.createRange();
      range.selectNodeContents(label);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    };
    const short = lines("介绍");
    const gap = percent.getBoundingClientRect().left - chapter.getBoundingClientRect().right;
    const long = lines("这是一段会自然换行的中文章节标题".repeat(4));
    return { short, gap, long, fits: row.scrollWidth <= row.clientWidth };
  });
  assert.equal(tocLayout.short, 1);
  assert.ok(tocLayout.gap >= 10 && tocLayout.gap <= 14, "the chapter column fills available width");
  assert.ok(tocLayout.long > 1 && tocLayout.fits, "long titles wrap before the percentage");
  await english.evaluate(() => document.querySelector(".epub-pager-toc-list").parentElement.remove());
  await english.evaluate(() => window.harness.mountPdf(true));
  await english.locator(".pager-reader-status").tap();
  await english.getByRole("button", { name: "Open Pager HZ settings", exact: true }).tap();
  assert.deepEqual(await english.evaluate(() => window.harness.settingEvents), ["open", "pdf-pager-hz"]);
  await english.locator(".pager-reader-status").tap();
  await english.getByRole("button", { name: "Adjust page width", exact: true }).tap();
  assert.doesNotMatch(await english.locator(".pager-reader-panel").innerText(), /\p{Script=Han}/u);
  assert.equal(await english.getByLabel("Minimum PDF display width").count(), 1);
  await english.locator(".pager-reader-panel").getByRole("button", { name: "Enter focus mode", exact: true }).tap();
  assert.equal(await english.locator(".pager-reader-panel").getByRole("button", { name: "Exit focus mode", exact: true }).count(), 1);
  await english.getByRole("button", { name: "Bookmarks (1)", exact: true }).tap();
  await english.getByRole("button", { name: "Delete Page 12", exact: true }).tap();
  assert.equal(await english.getByText('Delete bookmark “Page 12”?', { exact: true }).count(), 1);
  await english.getByRole("button", { name: "Cancel", exact: true }).tap();
  await english.getByRole("button", { name: "Close bookmarks", exact: true }).tap();
  await english.evaluate(async () => { window.unmountPdf(); window.englishLog = await window.harness.mountEnglishLog(); });
  for (const label of ["Reading log", "Today", "Yesterday", "Earlier", "This week", "This month"]) {
    assert.ok(await english.getByText(label, { exact: true }).count(), label);
  }
  assert.doesNotMatch(await english.locator(".pdf-pager-log-view").innerText(), /\p{Script=Han}/u);
  assert.equal(await english.locator(".pdf-pager-log-book-pages").first().textContent(), "Pages 2–5");
  await english.getByRole("button", { name: "Add and manage reading types", exact: true }).tap();
  assert.equal(await english.getByText("Manage reading types", { exact: true }).count(), 1);
  assert.equal(await english.getByLabel("Search or enter a new type").count(), 1);
  const untranslatedAttributes = await english.evaluate(() => {
    return [...document.querySelectorAll("[aria-label], [title], [placeholder]")].flatMap((element) => {
      return ["aria-label", "title", "placeholder"].map((name) => element.getAttribute(name) ?? "").filter((value) => /\p{Script=Han}/u.test(value));
    });
  });
  assert.deepEqual(untranslatedAttributes, [], "tooltips, placeholders and accessibility labels use English");
  assert.deepEqual(errors, []);
  await english.screenshot({ path: path.join(directory, "pager-hz-english-log.png") });
  const moved = await english.evaluate(() => window.harness.exerciseFolderMoves(window.englishPlugin));
  assert.equal(moved.root, "Library/reader-data");
  assert.equal(moved.saved, "Library/reader-data", "a moved data folder is persisted for the next open");
  assert.equal(moved.state.progress.page, 28);
  assert.equal(moved.state.progress.position, 0.6);
  assert.equal(moved.state.bookmarks[0].page, 10);
  await english.close();
  const split = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await split.goto(origin);
  const splitState = await split.evaluate(async () => {
    const plugin = await window.harness.initializePlugin();
    if (plugin.getPdfPagerSettings().recordFolder !== "99_assets/plugin-data/pdf-pager" || window.harness.files.size) {
      throw Error("Unexpected default folder or empty startup writes");
    }
    const legacy = { version: 5, recordFolder: "Sample/Records", mobileLogBottomPadding: 96,
      pdfTapPaging: true, noteLinks: { "Samples/Test.pdf": "Journal/Test.md" } };
    const a = new plugin.constructor(plugin.app, plugin.manifest);
    window.harness.storage.delete("pdf-pager-hz:reader-device-v1");
    a.savedData = structuredClone(legacy);
    await a.onload();
    const seeded = a.getPdfPagerSettings();
    await a.updateMobileLogBottomPadding(0);
    await a.updatePdfTapPaging(false);
    await a.linkReadingNote("Samples/Test.pdf", { path: "Journal/Changed.md" });
    const unchanged = JSON.stringify(legacy) === JSON.stringify(a.savedData);
    await a.updateIdleMinutes(15);
    const clean = structuredClone(a.savedData);
    const after = a.getPdfPagerSettings();
    const b = new plugin.constructor(plugin.app, plugin.manifest);
    b.savedData = structuredClone(legacy);
    await b.onload();
    const oldReplay = await b.links.lookup("Samples/Test.pdf");
    const restarted = b.getPdfPagerSettings();
    b.savedData.noteLinks["Other.pdf"] = "Other.md";
    let blocked = false;
    try { await b.updateIdleMinutes(10); } catch { blocked = true; }
    return { seeded, unchanged, clean, after, restarted, oldReplay, blocked, kept: b.savedData.noteLinks?.["Other.pdf"] };
  });
  assert.equal(splitState.clean.recordFolder, "Sample/Records");
  assert.equal(splitState.seeded.mobileLogBottomPadding, 96);
  assert.equal(splitState.seeded.pdfTapPaging, true);
  assert.equal(splitState.unchanged, true);
  assert.deepEqual(Object.keys(splitState.clean).sort(), ["dayEndMinutes", "idleMinutes", "readingTypes", "recordFolder", "sessionMergeMinutes", "version"]);
  assert.equal(splitState.clean.idleMinutes, 15);
  assert.equal(splitState.after.mobileLogBottomPadding, 0);
  assert.equal(splitState.restarted.pdfTapPaging, false);
  assert.equal(splitState.oldReplay, "Journal/Changed.md");
  assert.equal(splitState.blocked, true);
  assert.equal(splitState.kept, "Other.md");
  await split.close();
  console.log("Device-only preferences, legacy import, shared settings and old-client conflict checks passed.");

  const diagnostic = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  diagnostic.on("pageerror", (error) => errors.push(error.message));
  await diagnostic.goto(`${origin}/?language=en`);
  await diagnostic.evaluate(() => window.harness.exerciseDiagnosticStartup());
  await diagnostic.getByRole("button", { name: "View diagnostics", exact: true }).tap();
  assert.match(await diagnostic.locator(".pager-reader-diagnostics").innerText(), /test-diagnostic · Reading record migration[\s\S]+Fixture records are temporarily unavailable/);
  assert.match(await diagnostic.locator(".pager-reader-diagnostics").innerText(), /Current session · Pager HZ test\s+No errors recorded\s+Previous sessions/);
  await diagnostic.close();
  for (const mode of ["normal", "missing", "throwing", "retry"]) {
    const mobilePdf = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    mobilePdf.on("pageerror", (error) => errors.push(error.message));
    await mobilePdf.goto(origin);
    const pdfState = await mobilePdf.evaluate((mode) => window.harness.mountPdfWithDeferredSibling(mode), mode);
    assert.deepEqual(pdfState, { tapPaging: false, unopenedControls: 0 });
    const railOnPdf = mobilePdf.locator(".pager-reader-rail");
    await railOnPdf.getByText("1/3", { exact: true }).waitFor({ timeout: 4000 });
    await railOnPdf.getByRole("button", { name: "下一页", exact: true }).tap();
    await railOnPdf.getByText("2/3", { exact: true }).waitFor({ timeout: 4000 });
    const issues = await mobilePdf.evaluate(() => window.harness.storage.get("pdf-pager-hz:diagnostics") ?? []);
    assert.deepEqual(issues.map((issue) => issue.operation),
      mode === "throwing" ? ["添加 PDF 标题栏按钮"] : mode === "retry" ? ["恢复阅读标签页"] : []);
    assert.deepEqual(await mobilePdf.evaluate(() => window.notices), []);
    if (mode === "normal") {
      await mobilePdf.evaluate(() => {
        document.body.classList.add("is-phone", "has-native-chrome");
        document.body.style.setProperty("--native-toolbar-clearance", "80px");
      });
      await mobilePdf.waitForFunction(() => document.querySelector(".pager-reader-viewport").getBoundingClientRect().bottom === 764);
      await railOnPdf.locator(".pager-reader-status").tap();
      await mobilePdf.getByLabel("进入专注模式", { exact: true }).tap();
      assert.equal(await hiddenNav(mobilePdf), true);
      await mobilePdf.waitForFunction(() => document.querySelector(".pager-reader-viewport").getBoundingClientRect().bottom === 844);
    }
    await mobilePdf.evaluate(() => window.unmountPdf());
    assert.equal(await hiddenNav(mobilePdf), false, "plugin unload releases native buttons");
    assert.equal(await railOnPdf.count(), 0);
    await mobilePdf.close();
  }
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  desktop.on("pageerror", (error) => errors.push(error.message));
  await desktop.goto(`${origin}/?language=en`);
  await desktop.evaluate(() => window.harness.open());
  await desktop.waitForFunction(() => window.harness.view.ready && !window.harness.view.reformatting);
  await desktop.getByRole("button", { name: "Open reading settings", exact: true }).click();
  assert.equal(await desktop.getByRole("group", { name: "Page columns" }).count(), 1);
  assert.equal(await desktop.getByLabel("Column gap", { exact: true }).count(), 1);
  assert.doesNotMatch(await desktop.locator(".epub-pager-panel").innerText(), /\p{Script=Han}/u);
  await desktop.close();
  assert.deepEqual(errors, []);
  console.log("EPUB browser checks passed: hidden tabs, mobile auto layout, toolbar clearance, touch drag, touch tap/swipe, dated bookmarks, image index and pinch zoom, exact TOC anchors, pagination, font reflow, stable CFI, sync writes, chapters, bookmarks, close/reopen.");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
