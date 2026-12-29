import { configureLanguage, t } from "../../src/i18n.ts";
import Locations from "epubjs/src/locations.js";
import { EpubReaderView } from "../../src/epub-view";
import { StateStore } from "../../src/state-store";
import { bindPdfTapPaging } from "../../src/pdf-tap-paging";
import { PagerUi } from "../../src/pager-ui";
import { normalizeRecordFolder } from "../../src/settings";
import PdfPagerPlugin from "../../src/main";
import { openPagerSettings } from "../../src/settings";
import { createReadingSession, localDayKey, shiftDay } from "../../src/reading-log";
import { ReadingLogView } from "../../src/reading-log-view";
import { FileView, Platform, TFile, TFolder, getLanguage } from "./obsidian-stub";

configureLanguage(getLanguage());

const storage = new Map<string, unknown>();
const files = new Map<string, string>();
const folders = new Set<string>();
const fontFiles = new Map<string, ArrayBuffer>();
const listeners = new Map<string, Array<() => void>>();
const vaultListeners = new Map<string, Array<(file: unknown, oldPath: string) => void>>();
const settingEvents: string[] = [];
const app = {
  setting: { open: () => settingEvents.push("open"), openTabById: (id: string) => settingEvents.push(id) },
  loadLocalStorage: (key: string) => storage.get(key),
  saveLocalStorage: (key: string, value: unknown) => storage.set(key, value),
  vault: {
    getName: () => "browser-test", configDir: ".obsidian",
    getAllFolders: () => [],
    getMarkdownFiles: () => [],
    on: (name: string, listener: (file: unknown, oldPath: string) => void) => {
      vaultListeners.set(name, [...vaultListeners.get(name) ?? [], listener]);
      return { off: () => vaultListeners.set(name, (vaultListeners.get(name) ?? []).filter((callback) => callback !== listener)) };
    },
    readBinary: async () => (await fetch("/fixture.epub")).arrayBuffer(),
    adapter: {
      exists: async (path: string) => files.has(path) || folders.has(path) || fontFiles.has(path),
      list: async (path: string) => ({ files: [...files.keys()].filter((file) => file.startsWith(path + "/")) }),
      read: async (path: string) => { if (!files.has(path)) throw Error("missing"); return files.get(path); },
      write: async (path: string, value: string) => { files.set(path, value); },
      rename: async (from: string, to: string) => {
        if (!files.has(from) || files.has(to)) throw new Error("Unexpected rename");
        files.set(to, files.get(from)!);
        files.delete(from);
      },
      mkdir: async (path: string) => { folders.add(path); },
      readBinary: async (path: string) => fontFiles.get(path),
    },
  },
  metadataCache: {
    on: () => ({ off() {} }),
    getFileCache: () => ({}),
  },
  workspace: {
    getLeavesOfType: () => [],
    onLayoutReady() {},
    getActiveViewOfType: () => active ? view : null,
    on: (name: string, listener: () => void) => {
      listeners.set(name, [...listeners.get(name) ?? [], listener]);
      return { off: () => listeners.set(name, (listeners.get(name) ?? []).filter((fn) => fn !== listener)) };
    },
  },
};
const store = new StateStore(app as never, "records");
const plugin = { app, store, manifest: { id: "pdf-pager-hz" }, readingIdleMs: 300000, readingDayEndMinutes: 0, refreshReadingLog() {}, reportReaderIssue() {}, openSettings: () => openPagerSettings(app as never, "pdf-pager-hz"), syncFocusMode() {}, openReadingLog() {} };
let active = true;
const view = new EpubReaderView({ app } as never, plugin as never);
const file = { path: "fixture.epub", basename: "测试电子书", extension: "epub" };
view.file = file as never;
(window as unknown as Record<string, unknown>).notices = [];
(window as unknown as Record<string, unknown>).harness = {
  view, store, files, storage, settingEvents,
  mobile: () => {
    Platform.isMobile = true;
    document.body.classList.add("is-mobile");
    fontFiles.set(".obsidian/plugins/pdf-pager-hz/noto-serif-cjk-sc-2.003.otf", new ArrayBuffer(4));
  },
  layoutChanged: () => { for (const listener of listeners.get("layout-change") ?? []) listener(); },
  open: () => view.onLoadFile(file as never),
  holdNextIndex: () => {
    const original = Locations.prototype.generate;
    Locations.prototype.generate = function (chars: number) {
      Locations.prototype.generate = original;
      return new Promise<void>((resolve) => {
        (window as unknown as { resumeIndex: () => void }).resumeIndex = resolve;
      }).then(() => original.call(this, chars));
    };
  },
  pause: () => { active = false; for (const listener of listeners.get("active-leaf-change") ?? []) listener(); },
  resume: () => { active = true; for (const listener of listeners.get("active-leaf-change") ?? []) listener(); },
};

Object.assign((window as unknown as { harness: object }).harness, {
  bindPdfTapPaging,
  normalizeRecordFolder,
  configureLanguage,
  translate: t,
  async mountPdf(withBookmark = false) {
    await view.onUnloadFile();
    view.contentEl.remove();
    const native = new FileView({ app });
    native.containerEl.style.position = "relative";
    const noop = () => {};
    let ui: PagerUi;
    let focus = false;
    ui = new PagerUi(app as never, native as never, {
      previous: noop, next: noop, goTo: noop, addBookmark: noop, deleteBookmark: async () => [],
      fit: noop, width: noop, openReadingNote: noop, openReadingLog: noop, openSettings: plugin.openSettings,
      toggleFocusMode: () => { focus = !focus; ui.setFocusMode(focus, focus); },
    });
    const state = { bookmarks: withBookmark ? [{ id: "test", label: "Page 12", page: 12, updatedAt: 1 }] : [] };
    ui.setFile("fixture.pdf", state, 100);
    ui.update(12, 100, state);
    (window as unknown as { unmountPdf: () => void }).unmountPdf = () => { ui.destroy(); native.contentEl.remove(); };
  },
  async mountPdfWithDeferredSibling(mode: "normal" | "missing" | "throwing" | "retry" = "normal") {
    Platform.isMobile = true;
    document.body.classList.add("is-mobile");
    view.contentEl.remove();
    const unopened = {
      isDeferred: true,
      view: { getViewType: () => "pdf", containerEl: document.createElement("div") },
    };
    const pdfLeaf = { app, getViewState: () => ({ state: { file: "fixture.pdf" } }) };
    const native = new FileView(pdfLeaf);
    native.file = Object.assign(new TFile(), { path: "fixture.pdf", extension: "pdf" });
    const viewer = {
      container: native.contentEl,
      pdfDocument: { numPages: 3 },
      currentPageNumber: 1,
      currentScale: 1,
      currentScaleValue: "page-fit",
      scrollMode: 0,
      spreadMode: 0,
      getPageView: () => undefined,
    };
    Object.assign(native, {
      getViewType: () => "pdf",
      viewer: { child: { pdfViewer: { pdfViewer: viewer, eventBus: { on() {}, off() {} } } } },
    });
    if (mode === "missing") Object.assign(native, { addAction: undefined });
    if (mode === "throwing") Object.assign(native, { addAction() { throw Error("Header unavailable"); } });
    let retry = mode === "retry";
    let layoutReady: () => void = () => {};
    const appWithPdf = {
      ...app,
      workspace: {
        ...app.workspace,
        getLeavesOfType: (type: string) => {
          if (retry) { retry = false; throw Error("Pending layout"); }
          return type === "pdf" ? [unopened, { view: native }] : [];
        },
        getActiveViewOfType: (type: typeof FileView) => type === FileView ? native : null,
        onLayoutReady: (callback: () => void) => { layoutReady = callback; },
      },
    };
    const instance = new PdfPagerPlugin(appWithPdf as never, { id: "pdf-pager-hz", version: "test" } as never);
    await instance.onload();
    layoutReady();
    (window as unknown as { unmountPdf: () => void }).unmountPdf = () => { instance.onunload(); instance.unload(); };
    return {
      tapPaging: instance.getPdfPagerSettings().pdfTapPaging,
      unopenedControls: unopened.view.containerEl.childElementCount,
    };
  },
  async mountEnglishLog() {
    const today = localDayKey();
    const sessions = [today, shiftDay(today, -1), shiftDay(today, -3)].map((day, index) => ({
      ...createReadingSession(String(index), day, Date.now(), 2),
      pdfPath: "English book.pdf", deviceId: "test", durationMs: 3_900_000, endPage: 5,
    }));
    const logHost = {
      app,
      store: { readingSessions: async () => sessions },
      getReadingTypes: () => ["Research"],
      getReadingLogPreferences: () => ({ sessionMergeMinutes: 0, dayEndMinutes: 0, mobileLogBottomPadding: 72 }),
      resolveReadingNote: async () => null,
      openPdf() {},
    };
    const log = new ReadingLogView({ app } as never, logHost as never);
    await log.onOpen();
    const host = log as unknown as { manageTypes(): void };
    return { manageTypes: () => host.manageTypes(), close: () => { log.unload(); log.contentEl.remove(); } };
  },
  async initializePlugin() {
    const instance = new PdfPagerPlugin(app as never, { id: "pdf-pager-hz", version: "test" } as never);
    await instance.onload();
    return instance;
  },
  async exerciseDiagnosticStartup() {
    const instance = new PdfPagerPlugin(app as never, { id: "pdf-pager-hz", version: "test-diagnostic" } as never);
    const enumerate = app.vault.adapter.list;
    const root = ".obsidian/plugins/pdf-pager-hz/records";
    folders.add(root);
    app.vault.adapter.list = async (path) => {
      if (path === root) throw Error("Fixture records are temporarily unavailable");
      return enumerate(path);
    };
    try { await instance.onload(); }
    finally { app.vault.adapter.list = enumerate; folders.delete(root); }
    instance.onunload();
    instance.unload();
    // The same diagnostic must be available after the next plugin load.
    const restarted = new PdfPagerPlugin(app as never, { id: "pdf-pager-hz", version: "test" } as never);
    await restarted.onload();
    const tab = restarted.settingsTabs[0] as unknown as { display(): void; containerEl: HTMLElement };
    tab.display();
    document.body.append(tab.containerEl);
  },
  async exerciseFolderMoves(instance: PdfPagerPlugin) {
    await instance.updateRecordFolder("Resource/reader-data");
    await instance.store.recordProgress("Resource/books/book.pdf", 28, 0.6);
    await instance.store.addBookmark("Resource/books/book.pdf", 10);
    for (const [path, content] of [...files]) {
      if (path.startsWith("Resource/")) {
        files.set("Library" + path.slice("Resource".length), content);
        files.delete(path);
      }
    }
    for (const path of [...folders]) {
      if (path === "Resource" || path.startsWith("Resource/")) {
        folders.add("Library" + path.slice("Resource".length));
        folders.delete(path);
      }
    }
    const folder = new TFolder() as TFolder & { path: string };
    folder.path = "Intermediate";
    for (const callback of vaultListeners.get("rename") ?? []) callback(folder, "Resource");
    folder.path = "Library";
    for (const callback of vaultListeners.get("rename") ?? []) callback(folder, "Intermediate");
    await (instance as unknown as { pendingRename: Promise<void> }).pendingRename;
    return {
      root: instance.getPdfPagerSettings().recordFolder,
      saved: (instance as unknown as { savedData: { recordFolder: string } }).savedData.recordFolder,
      state: await instance.store.load("Library/books/book.pdf"),
    };
  },
  mountLog() {
    const opened: string[] = [];
    const log = new ReadingLogView({ app } as never, { app, openPdf: (path: string) => opened.push(path) } as never);
    log.contentEl.addClass("pdf-pager-log-view");
    const grid = log.contentEl.createDiv("pdf-pager-log-grid");
    const render = log as unknown as { renderBook(parent: HTMLElement, item: unknown): void };
    for (const name of ["从日志打开一本标题特别长的电子书以确认手机上可以完整阅读书名.epub", "另一份书籍.pdf"]) {
      render.renderBook(grid, { summary: { pdfPath: name, durationMs: 60_000, minPage: 1, maxPage: 2, sessions: [] }, note: null, status: "unlinked", type: "book" });
    }
    (window as unknown as { openedFromLog: string[] }).openedFromLog = opened;
  },
});
