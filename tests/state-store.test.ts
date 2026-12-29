import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, access, readFile, readdir, writeFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "obsidian";
import { createReadingSession } from "../src/reading-log.ts";
import { pathKey } from "../src/reading-state.ts";
import { recordFileName, StateStore } from "../src/state-store.ts";

class MemoryAdapter {
  files = new Map<string, string>();
  folders = new Set<string>();
  failWritePrefix?: string;
  async exists(path: string): Promise<boolean> { return this.files.has(path) || this.folders.has(path); }
  async mkdir(path: string): Promise<void> { this.folders.add(path); }
  async list(path: string): Promise<{ files: string[]; folders: string[] }> {
    return { files: [...this.files.keys()].filter((file) => file.startsWith(path + "/")), folders: [] };
  }
  async read(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error("missing file");
    return value;
  }
  async write(path: string, value: string): Promise<void> {
    if (this.failWritePrefix && path.startsWith(this.failWritePrefix)) throw new Error("write failed");
    this.files.set(path, value);
  }
  async remove(path: string): Promise<void> { this.files.delete(path); }
}

function memoryApp(adapter: MemoryAdapter, storage: Map<string, unknown>): App {
  return {
    vault: { getName: () => "test-vault", configDir: ".obsidian", adapter },
    loadLocalStorage: (key: string) => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => storage.set(key, value),
  } as unknown as App;
}

test("EPUB CFI progress and bookmarks merge across devices without mixing same-title files", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  storage.set("pdf-pager-hz:device:test-vault", "device-aaaaaaaa");
  const first = new StateStore(memoryApp(adapter, storage));
  const start = { cfi: "epubcfi(/6/2!/4/2/1:0)", percentage: 0.1, chapter: "一" };
  await first.recordEpubProgress("甲/书.epub", start);
  await first.addEpubBookmark("甲/书.epub", start);
  storage.set("pdf-pager-hz:device:test-vault", "device-bbbbbbbb");
  const second = new StateStore(memoryApp(adapter, storage));
  assert.deepEqual((await second.load("甲/书.epub")).progress?.epub, start);
  const end = { ...start, cfi: "epubcfi(/6/2!/4/2/1:500)", percentage: 0.6 };
  await second.recordEpubProgress("甲/书.epub", end);
  await first.recordEpubProgress("乙/书.epub", start);
  assert.deepEqual((await first.load("甲/书.epub")).progress?.epub, end);
  assert.deepEqual((await first.load("乙/书.epub")).progress?.epub, start);
  assert.deepEqual((await second.load("甲/书.epub")).bookmarks[0]?.epub, start);
  await first.rename("甲/书.epub", "甲/重命名.epub");
  assert.deepEqual((await second.load("甲/重命名.epub")).progress?.epub, end);
  assert.ok(recordFileName("甲/书.epub", "device-aaaaaaaa").startsWith("书__"));
});

test("two devices keep independent files, merge bookmarks, and follow a PDF rename", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  const app = memoryApp(adapter, storage);
  storage.set("pdf-pager-hz:device:test-vault", "device-aaaaaaaa");
  const first = new StateStore(app);
  await first.recordProgress("资料/论文.pdf", 10);
  const withFirstBookmark = await first.addBookmark("资料/论文.pdf", 4);
  const firstBookmark = withFirstBookmark.bookmarks[0];

  storage.set("pdf-pager-hz:device:test-vault", "device-bbbbbbbb");
  const second = new StateStore(app);
  assert.equal((await second.load("资料/论文.pdf")).progress?.page, 10);
  await second.addBookmark("资料/论文.pdf", 8);
  assert.equal((await first.load("资料/论文.pdf")).bookmarks.length, 2);
  await first.deleteBookmark("资料/论文.pdf", firstBookmark);
  assert.deepEqual((await second.load("资料/论文.pdf")).bookmarks.map((b) => b.page), [8]);
  assert.equal(adapter.files.size, 2);

  await first.rename("资料/论文.pdf", "资料/论文-新版.pdf");
  assert.equal((await second.load("资料/论文-新版.pdf")).progress?.page, 10);
  assert.deepEqual((await second.load("资料/论文-新版.pdf")).bookmarks.map((b) => b.page), [8]);
  assert.equal((await first.load("资料/论文.pdf")).bookmarks.length, 0);

  await first.renamePrefix("资料", "研究/资料");
  assert.equal((await second.load("研究/资料/论文-新版.pdf")).progress?.page, 10);
  assert.equal((await first.load("资料/论文-新版.pdf")).bookmarks.length, 0);
});

test("explicit plugin folders still accept legacy vault records", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  const path = "资料/旧论文.pdf";
  const device = "device-aaaaaaaa";
  const legacyRoot = "99_assets/plugin-data/pdf-pager";
  adapter.folders.add(legacyRoot);
  adapter.files.set(`${legacyRoot}/${pathKey(path)}-${device}.json`, JSON.stringify({
    version: 1,
    pdfPath: path,
    deviceId: device,
    progress: { page: 6, position: 0.5, updatedAt: 100 },
    bookmarks: {},
  }));
  storage.set("pdf-pager-hz:device:test-vault", device);
  const app = memoryApp(adapter, storage);

  const store = new StateStore(app, ".obsidian/plugins/pdf-pager-hz/records");
  assert.equal((await store.load(path)).progress?.page, 6);
  assert.equal(adapter.files.has(`.obsidian/plugins/pdf-pager-hz/records/${recordFileName(path, device)}`), true);
});

test("record filenames expose the PDF title while retaining collision-resistant keys", () => {
  const path = "30_resource/book/科幻小说/盲视 ((加) 彼得·沃茨) .pdf";
  const device = "4bc4260a-2bcd-411c-9fd7-a403ee56a890";
  assert.equal(
    recordFileName(path, device),
    `盲视 ((加) 彼得·沃茨)__${pathKey(path)}__设备-${pathKey(device)}.json`,
  );
  assert.equal(recordFileName("资料/Windows:入门?.pdf", device).includes(":"), false);
});

test("opaque legacy filenames migrate to readable names without changing record data", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  const app = memoryApp(adapter, storage);
  const root = "99_assets/plugin-data/pdf-pager";
  const path = "资料/同步书.pdf";
  const device = "device-aaaaaaaa";
  const oldFile = `${root}/${pathKey(path)}-${device}.json`;
  const newFile = `${root}/${recordFileName(path, device)}`;
  adapter.folders.add(root);
  adapter.files.set(oldFile, JSON.stringify({
    version: 1, pdfPath: path, deviceId: device,
    progress: { page: 18, position: 0.25, updatedAt: 100 }, bookmarks: {}, sessions: {},
  }));
  storage.set("pdf-pager-hz:device:test-vault", device);

  const store = new StateStore(app, root);
  assert.equal(await store.migrateReadableFileNames(), 1);
  assert.equal(adapter.files.has(oldFile), false);
  assert.equal(adapter.files.has(newFile), true);
  assert.equal((await store.load(path)).progress?.page, 18);
});

test("reading sessions stay per-device and follow PDF renames", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  const app = memoryApp(adapter, storage);
  storage.set("pdf-pager-hz:device:test-vault", "device-aaaaaaaa");
  const first = new StateStore(app);
  await first.upsertReadingSession("资料/书.pdf", {
    id: "a-session", day: "2026-10-08", startedAt: 100, endedAt: 200, durationMs: 100,
    startPage: 1, endPage: 2, minPage: 1, maxPage: 2, updatedAt: 200,
  });
  storage.set("pdf-pager-hz:device:test-vault", "device-bbbbbbbb");
  const second = new StateStore(app);
  await second.upsertReadingSession("资料/书.pdf", {
    id: "b-session", day: "2026-10-08", startedAt: 300, endedAt: 400, durationMs: 100,
    startPage: 3, endPage: 4, minPage: 3, maxPage: 4, updatedAt: 400,
  });
  assert.deepEqual((await first.readingSessions()).map((item) => item.id), ["a-session", "b-session"]);
  await first.rename("资料/书.pdf", "资料/新书.pdf");
  const renamed = await second.readingSessions();
  assert.equal(renamed.every((item) => item.pdfPath === "资料/新书.pdf"), true);
});

test("custom record folder receives a merged copy without deleting the default records", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  const app = memoryApp(adapter, storage);
  storage.set("pdf-pager-hz:device:test-vault", "device-aaaaaaaa");
  const store = new StateStore(app);
  await store.recordProgress("资料/同步书.pdf", 12, 0.4);
  const defaultFile = `99_assets/plugin-data/pdf-pager/${recordFileName("资料/同步书.pdf", "device-aaaaaaaa")}`;
  assert.equal(adapter.files.has(defaultFile), true);

  const copied = await store.setRoot("99_assets/sync/pdf-pager");
  const customFile = `99_assets/sync/pdf-pager/${recordFileName("资料/同步书.pdf", "device-aaaaaaaa")}`;
  assert.equal(copied, 1);
  assert.equal(adapter.files.has(defaultFile), true);
  assert.equal(adapter.files.has(customFile), true);
  assert.equal((await store.load("资料/同步书.pdf")).progress?.page, 12);
});

test("a failed folder migration keeps subsequent writes in the previous record folder", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  const app = memoryApp(adapter, storage);
  storage.set("pdf-pager-hz:device:test-vault", "device-aaaaaaaa");
  const store = new StateStore(app);
  const path = "资料/迁移失败.pdf";
  await store.recordProgress(path, 4);

  adapter.failWritePrefix = "99_assets/sync/pdf-pager/";
  await assert.rejects(store.setRoot("99_assets/sync/pdf-pager"), /write failed/);
  adapter.failWritePrefix = undefined;
  await store.recordProgress(path, 7);

  const defaultFile = `99_assets/plugin-data/pdf-pager/${recordFileName(path, "device-aaaaaaaa")}`;
  const record = JSON.parse(adapter.files.get(defaultFile) ?? "null") as { progress?: { page?: number } };
  assert.equal(record.progress?.page, 7);
});

test("a device write advances beyond timestamps already synced from another device", async () => {
  const adapter = new MemoryAdapter();
  const storage = new Map<string, unknown>();
  const app = memoryApp(adapter, storage);
  const root = ".obsidian/plugins/pdf-pager-hz/records";
  const path = "资料/时钟偏差.pdf";
  const future = Date.now() + 24 * 60 * 60_000;
  adapter.folders.add(root);
  adapter.files.set(`${root}/${pathKey(path)}-device-aaaaaaaa.json`, JSON.stringify({
    version: 1,
    pdfPath: path,
    deviceId: "device-aaaaaaaa",
    progress: { page: 5, position: 0, updatedAt: future },
    bookmarks: {},
    sessions: {},
  }));
  storage.set("pdf-pager-hz:device:test-vault", "device-bbbbbbbb");
  const second = new StateStore(app);
  const state = await second.recordProgress(path, 9, 0.25);
  assert.equal(state.progress?.page, 9);
  assert.equal((state.progress?.updatedAt ?? 0) > future, true);
});


test("moving and renaming an entire vault preserves PDF and EPUB progress, bookmarks and logs", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "pager-vault-relocation-"));
  try {
    for (const recordFolder of [".obsidian/plugins/pdf-pager-hz/records", "99_assets/plugin-data/pdf-pager"]) {
      const prefix = recordFolder.startsWith(".obsidian") ? "default" : "custom";
      const original = join(temporary, prefix, "original", "Reading vault");
      const relocated = join(temporary, prefix, "new-location", "Renamed vault");
      const storage = new Map<string, unknown>();
      const diskApp = (root: string, vaultName: string): App => ({
        vault: {
          getName: () => vaultName,
          configDir: ".obsidian",
          adapter: {
            exists: async (path: string) => access(join(root, path)).then(() => true, () => false),
            mkdir: async (path: string) => { await mkdir(join(root, path)); },
            list: async (path: string) => {
              const entries = await readdir(join(root, path), { withFileTypes: true });
              return {
                files: entries.filter((entry) => entry.isFile()).map((entry) => `${path}/${entry.name}`),
                folders: entries.filter((entry) => entry.isDirectory()).map((entry) => `${path}/${entry.name}`),
              };
            },
            read: (path: string) => readFile(join(root, path), "utf8"),
            write: (path: string, value: string) => writeFile(join(root, path), value),
          },
        },
        loadLocalStorage: (key: string) => storage.get(key) ?? null,
        saveLocalStorage: (key: string, value: unknown) => storage.set(key, value),
      } as unknown as App);
      const settingsPath = ".obsidian/plugins/pdf-pager-hz/data.json";
      await mkdir(join(original, ".obsidian/plugins/pdf-pager-hz"), { recursive: true });
      await writeFile(join(original, settingsPath), JSON.stringify({
        recordFolder, noteLinks: { "Books/book.pdf": "Notes/book.md" },
      }));
      const before = new StateStore(diskApp(original, "Reading vault"), recordFolder);
      await before.recordProgress("Books/book.pdf", 42, 0.65);
      await before.addBookmark("Books/book.pdf", 23);
      const location = { cfi: "epubcfi(/6/2!/4/2/1:500)", percentage: 0.42, chapter: "Chapter 2" };
      await before.recordEpubProgress("Books/book.epub", location);
      await before.addEpubBookmark("Books/book.epub", location);
      for (const path of ["Books/book.pdf", "Books/book.epub"]) {
        const session = createReadingSession(path, "2026-11-29", Date.now(), 1);
        await before.upsertReadingSession(path, { ...session, durationMs: 600_000 });
      }
      const pdfState = await before.load("Books/book.pdf");
      const epubState = await before.load("Books/book.epub");
      const sessions = await before.readingSessions();
      await mkdir(join(temporary, prefix, "new-location"), { recursive: true });
      await rename(original, relocated);
      const settings = JSON.parse(await readFile(join(relocated, settingsPath), "utf8")) as {
        recordFolder: string; noteLinks: Record<string, string>;
      };
      const after = new StateStore(diskApp(relocated, "Renamed vault"), settings.recordFolder);
      assert.deepEqual(await after.load("Books/book.pdf"), pdfState);
      assert.deepEqual(await after.load("Books/book.epub"), epubState);
      assert.deepEqual(await after.readingSessions(), sessions);
      assert.equal(settings.noteLinks["Books/book.pdf"], "Notes/book.md");
      await after.recordProgress("Books/book.pdf", 43, 0.2);
      assert.equal((await after.load("Books/book.pdf")).progress?.page, 43);
      await assert.rejects(access(original), { code: "ENOENT" });
      const records = await readdir(join(relocated, recordFolder));
      for (const file of records) {
        const content = await readFile(join(relocated, recordFolder, file), "utf8");
        assert.equal(content.includes(original), false);
        assert.equal(content.includes(relocated), false);
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});


test("renaming a data-folder ancestor follows the moved records before migrating book paths", async () => {
  const adapter = new MemoryAdapter();
  const app = memoryApp(adapter, new Map());
  const store = new StateStore(app, "Resource/plugin-data/pdf-pager");
  await store.recordProgress("Resource/books/book.pdf", 24, 0.7);
  await store.addBookmark("Resource/books/book.pdf", 17);
  await store.recordEpubProgress("Resource/books/book.epub", {
    cfi: "epubcfi(/6/2!/4/2/1:500)", percentage: 0.42, chapter: "Chapter",
  });
  await store.upsertReadingSession("Resource/books/book.pdf", {
    ...createReadingSession("session", "2026-11-29", 100, 20), durationMs: 60_000,
  });
  const pdfState = await store.load("Resource/books/book.pdf");
  const epubState = await store.load("Resource/books/book.epub");
  for (const [path, content] of [...adapter.files]) {
    if (path.startsWith("Resource/")) {
      adapter.files.set("Library" + path.slice("Resource".length), content);
      adapter.files.delete(path);
    }
  }
  for (const path of [...adapter.folders]) {
    if (path === "Resource" || path.startsWith("Resource/")) {
      adapter.folders.add("Library" + path.slice("Resource".length));
      adapter.folders.delete(path);
    }
  }
  assert.equal(store.followFolderRename("Res", "Different"), null);
  // Two rapid rename events can arrive after the filesystem reaches its final path.
  assert.equal(store.followFolderRename("Resource", "Intermediate"), "Intermediate/plugin-data/pdf-pager");
  assert.equal(store.followFolderRename("Intermediate", "Library"), "Library/plugin-data/pdf-pager");
  await store.renamePrefix("Resource", "Intermediate");
  await store.renamePrefix("Intermediate", "Library");
  assert.deepEqual(await store.load("Library/books/book.pdf"), pdfState);
  assert.deepEqual(await store.load("Library/books/book.epub"), epubState);
  assert.equal((await store.readingSessions())[0].pdfPath, "Library/books/book.pdf");
  await store.renamePrefix("Resource", "Library");
  await store.recordProgress("Library/books/book.pdf", 25, 0.1);
  assert.equal((await store.load("Library/books/book.pdf")).progress?.page, 25);
  assert.equal([...adapter.files.keys()].some((path) => path.startsWith("Resource/")), false);
});

test("bookmarks share one stored position and the PDF toggle removes synced copies", async () => {
  const adapter = new MemoryAdapter();
  const a = new StateStore(memoryApp(adapter, new Map()), "records");
  const b = new StateStore(memoryApp(adapter, new Map()), "records");
  await Promise.all([a.addBookmark("Book.pdf", 6), b.addBookmark("Book.pdf", 6)]);
  const before = await a.load("Book.pdf");
  assert.equal(before.bookmarks.length, 1);
  assert.ok(before.bookmarks[0].createdAt);
  await a.toggleBookmark("Book.pdf", 6);
  assert.equal((await b.load("Book.pdf")).bookmarks.length, 0);
  await a.toggleBookmark("Book.pdf", 6);
  assert.equal((await b.load("Book.pdf")).bookmarks.length, 1);
  const position = { cfi: "epubcfi(/6/2!/4/2/1:4)", chapter: "Chapter 1", percentage: 0.1 };
  await a.addEpubBookmark("Book.epub", position);
  await b.addEpubBookmark("Book.epub", { ...position, percentage: 0.11 });
  assert.equal((await a.load("Book.epub")).bookmarks.length, 1);
});

test("an unreadable destination cannot replace newer progress during migration or rename", async () => {
  for (const action of ["filename", "folder", "rename"]) {
    const adapter = new MemoryAdapter();
    const root = "test-records";
    const device = "fixture-device";
    const path = "Books/Sample.pdf";
    const store = new StateStore(memoryApp(adapter, new Map([["pdf-pager-hz:device:test-vault", device]])), root);
    const nextPath = action === "rename" ? "Books/Moved.pdf" : path;
    const nextRoot = action === "folder" ? "archive" : root;
    const source = root + "/" + pathKey(path) + "-" + device + ".json";
    const target = nextRoot + "/" + recordFileName(nextPath, device);
    const record = (pdfPath: string, page: number) => JSON.stringify({
      version: 1, deviceId: device, pdfPath, progress: { page, updatedAt: page }, bookmarks: {}, sessions: {},
    });
    adapter.folders.add(root);
    adapter.folders.add(nextRoot);
    adapter.files.set(source, record(path, 12));
    adapter.files.set(target, record(nextPath, 19));
    const read = adapter.read.bind(adapter);
    adapter.read = async (key) => {
      if (key === target) throw new Error("temporarily unavailable");
      return read(key);
    };
    const migrate = () => action === "filename" ? store.migrateReadableFileNames()
      : action === "folder" ? store.setRoot(nextRoot) : store.rename(path, nextPath);
    if (action === "filename") assert.equal(await migrate(), 0);
    else await assert.rejects(migrate(), /temporarily unavailable/);
    assert.equal(adapter.files.get(target), record(nextPath, 19));
    assert.equal(adapter.files.get(source), record(path, 12));
    adapter.read = read;
    await migrate();
    await migrate();
    assert.equal((await store.load(nextPath)).progress?.page, 19);
    assert.equal(adapter.files.has(source), action === "folder");
  }
});

test("invalid, mismatched or unverified migration targets never cause source removal", async () => {
  const root = "test-records";
  const device = "fictional-device";
  const pdfPath = "Samples/Test.epub";
  const source = root + "/" + pathKey(pdfPath) + "-" + device + ".json";
  const target = root + "/" + recordFileName(pdfPath, device);
  const old = { version: 1, deviceId: device, pdfPath, bookmarks: {}, sessions: {} };
  for (const conflict of ["{", JSON.stringify({ ...old, deviceId: "other-device" }),
    JSON.stringify({ ...old, pdfPath: "Samples/Other.epub" }), undefined]) {
    const adapter = new MemoryAdapter();
    const store = new StateStore(memoryApp(adapter, new Map()), root);
    adapter.folders.add(root);
    adapter.files.set(source, JSON.stringify(old));
    if (conflict !== undefined) adapter.files.set(target, conflict);
    else adapter.write = async () => { adapter.files.set(target, "incomplete"); };
    assert.equal(await store.migrateReadableFileNames(), 0);
    assert.equal(adapter.files.get(source), JSON.stringify(old));
    assert.equal(adapter.files.get(target), conflict ?? "incomplete");
  }
});

test("switching folders stops on unreadable source records and retries after recovery", async () => {
  const adapter = new MemoryAdapter();
  const store = new StateStore(memoryApp(adapter, new Map()), "old");
  await store.recordProgress("Samples/Test.pdf", 19);
  const [source] = adapter.files.keys();
  const read = adapter.read.bind(adapter);
  adapter.read = async () => { throw new Error("sync pending"); };
  await assert.rejects(store.setRoot("new"));
  assert.equal(adapter.files.size, 1);
  adapter.read = read;
  await store.recordProgress("Samples/Test.pdf", 20);
  assert.equal(JSON.parse(await read(source)).progress.page, 20);
  assert.equal(await store.setRoot("new"), 1);
  assert.equal(await store.setRoot("new"), 0);
  assert.equal(adapter.files.size, 2);
});

test("an unset folder reads old plugin records and writes only real data to the vault default", async () => {
  const adapter = new MemoryAdapter();
  const device = "device-aaaaaaaa";
  const app = memoryApp(adapter, new Map([["pdf-pager-hz:device:test-vault", device]]));
  const path = "Books/Example.pdf";
  const store = new StateStore(app);
  await store.migrateReadableFileNames();
  await store.load(path);
  await new StateStore(app).setRoot("Unused");
  assert.equal(adapter.files.size + adapter.folders.size, 0);
  const old = new StateStore(app, ".obsidian/plugins/pdf-pager-hz/records");
  await old.recordProgress(path, 8);
  await old.addBookmark(path, 6);
  const [original, raw] = [...adapter.files][0];
  assert.equal((await store.load(path)).progress?.page, 8);
  await Promise.all([store.recordProgress(path, 9), store.addBookmark(path, 10)]);
  const saved = await new StateStore(app, "  ").load(path);
  assert.equal(saved.progress?.page, 9);
  assert.deepEqual(saved.bookmarks.map(b => b.page).sort((a, b) => a - b), [6, 10]);
  assert.equal(adapter.files.get(original), raw);
  assert.ok(adapter.files.has("99_assets/plugin-data/pdf-pager/" + recordFileName(path, device)));
  assert.equal(adapter.files.size, 2);
});
