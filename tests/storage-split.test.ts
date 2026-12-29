import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { DeviceStore } from "../src/device-preferences.ts";
import { NoteLinks, replayNoteLinks } from "../src/note-links.ts";
import { StateStore } from "../src/state-store.ts";
import type { App } from "obsidian";

class Disk {
  files = new Map<string, string>();
  folders = new Set<string>();
  badRead = "";
  partial = false;
  async exists(p: string) { return this.files.has(p) || this.folders.has(p); }
  async mkdir(p: string) { this.folders.add(p); }
  async list(p: string) {
    return { files: [...this.files.keys()].filter(f => f.slice(0, f.lastIndexOf("/")) === p), folders: [] };
  }
  async read(p: string) {
    if (!this.files.has(p) || p === this.badRead) throw Error("unavailable");
    return this.files.get(p)!;
  }
  async write(p: string, raw: string) { this.files.set(p, this.partial ? "{" : raw); }
  async rename(from: string, to: string) {
    if (this.files.has(to)) throw Error("collision");
    this.files.set(to, await this.read(from));
    this.files.delete(from);
  }
}

function device() {
  const local = new Map<string, unknown>();
  return {
    local, loadLocalStorage: (key: string) => local.get(key),
    saveLocalStorage: (key: string, value: unknown) => { local.set(key, structuredClone(value)); },
  };
}

const book = "Samples/A.pdf";
const note = "Notes/A.md";
const legacy = { [book]: note, "Samples/B.epub": "Notes/B.md" };
const root = "Shared/Reader";

test("mobile preferences are seeded only once and stay per device", () => {
  const a = device(), b = device();
  const source = { mobileLogBottomPadding: 104, pdfTapPaging: true };
  const first = new DeviceStore(a, source);
  first.initialize();
  first.update({ pdfTapPaging: false, mobileLogBottomPadding: 0 });
  const second = new DeviceStore(b, source);
  second.initialize();
  assert.deepEqual(second.values, source);
  second.update({ mobileLogBottomPadding: 222 });
  assert.equal(second.values.mobileLogBottomPadding, 160);
  const back = new DeviceStore(a, source);
  back.initialize();
  assert.deepEqual(back.values, { pdfTapPaging: false, mobileLogBottomPadding: 0 });
  const fresh = new DeviceStore(device(), {});
  fresh.initialize();
  assert.deepEqual(fresh.values, { pdfTapPaging: false, mobileLogBottomPadding: 72 });
});

test("device storage failures do not report unsaved preferences as active", () => {
  const app = device();
  const store = new DeviceStore(app, {});
  store.initialize();
  app.saveLocalStorage = () => {};
  assert.throws(() => store.update({ pdfTapPaging: true }));
  assert.equal(store.values.pdfTapPaging, false);
  for (const key of app.local.keys()) app.local.set(key, "broken");
  assert.throws(() => new DeviceStore(app, {}).initialize());
});

test("legacy snapshots import once and do not undo a relink or revive a renamed book", async () => {
  const disk = new Disk();
  const a = new NoteLinks(disk, root, legacy);
  await a.initialize();
  const original = [...disk.files.entries()][0];
  await a.initialize();
  await new NoteLinks(disk, root, legacy).initialize();
  assert.equal(disk.files.size, 1);
  await a.link(book, "Notes/Replacement.md");
  await a.rename("Samples", "Library", true);
  await a.rename("Notes", "Log", true);
  const b = new NoteLinks(disk, root, legacy);
  await b.initialize();
  assert.equal(await b.lookup(book), undefined);
  assert.equal(await b.lookup("Library/A.pdf"), "Log/Replacement.md");
  assert.equal(await b.lookup("Library/B.epub"), "Log/B.md");
  assert.equal(disk.files.get(original[0]), original[1]);
  assert.equal(disk.files.size, 4);
});

test("concurrent edits on two devices converge after sync without sharing preference files", async () => {
  const disk1 = new Disk(), disk2 = new Disk();
  const a = new NoteLinks(disk1, root, legacy);
  const b = new NoteLinks(disk2, root, legacy);
  await Promise.all([a.link(book, "Work/Review.md"), b.link("Books/C.pdf", "Work/C.md")]);
  for (const [name, body] of [...disk1.files, ...disk2.files]) {
    disk1.files.set(name, body);
    disk2.files.set(name, body);
  }
  for (const store of [a, b]) {
    await store.initialize();
    assert.equal(await store.lookup(book), "Work/Review.md");
    assert.equal(await store.lookup("Books/C.pdf"), "Work/C.md");
  }
  assert.equal(disk1.files.size, 3);
});

test("partial writes stay pending, recovery retries do not overwrite an unreadable event", async () => {
  const disk = new Disk();
  const links = new NoteLinks(disk, root, legacy);
  disk.partial = true;
  await assert.rejects(links.initialize());
  assert.ok([...disk.files.keys()].every(name => name.endsWith(".pending")));
  disk.partial = false;
  await links.initialize();
  const file = [...disk.files.keys()].find(f => f.endsWith(".json"))!;
  const saved = disk.files.get(file)!;
  disk.badRead = file;
  await assert.rejects(links.link(book, "New.md"));
  disk.badRead = "";
  assert.equal(disk.files.get(file), saved);
  disk.files.set(file, "malformed");
  await assert.rejects(links.initialize());
  assert.equal(disk.files.get(file), "malformed");
  disk.files.set(file, saved);
  await links.initialize();
  assert.equal(await links.lookup(book), note);
  await assert.rejects(new NoteLinks(disk, root, { [book]: "../private.md" }).initialize());
});

test("a failed settings write aborts both folder changes, then a retry preserves history", async () => {
  const disk = new Disk();
  const app = { ...device(), vault: { getName: () => "fixture", adapter: disk, configDir: ".obsidian" } } as unknown as App;
  const links = new NoteLinks(disk, root, legacy);
  const records = new StateStore(app, root);
  await links.initialize();
  await records.recordProgress(book, 13);
  const next = "Library/Data";
  const change = (commit: () => Promise<void>) => records.setRoot(next, () => links.copyTo(next, commit));
  await assert.rejects(change(async () => { throw Error("settings unavailable"); }));
  await records.recordProgress(book, 15);
  await links.link(book, "Notes/New.md");
  assert.equal(await new NoteLinks(disk, root).lookup(book), "Notes/New.md");
  assert.equal((await new StateStore(app, root).load(book)).progress?.page, 15);
  await change(async () => {});
  assert.equal(await new NoteLinks(disk, next).lookup(book), "Notes/New.md");
  assert.equal((await new StateStore(app, next).load(book)).progress?.page, 15);
  assert.equal(await new NoteLinks(disk, root).lookup(book), "Notes/New.md");
});

test("offline replay from copied events preserves changes and ignores partial files", async () => {
  const disk = new Disk();
  const links = new NoteLinks(disk, root, legacy);
  await links.initialize();
  await links.rename(book, "Renamed.pdf", false);
  await links.link("Renamed.pdf", "New.md");
  const files = new Map([...disk.files].reverse().map(([path, data]) => [path.split("/").pop()!, data]));
  files.set("ignore.pending", "{");
  assert.deepEqual(replayNoteLinks(files), { "Renamed.pdf": "New.md", "Samples/B.epub": "Notes/B.md" });
  files.set("links-1-invalid.json", "{");
  assert.throws(() => replayNoteLinks(files));
});

test("concurrent targets for one book require an explicit resolution before settlement", async () => {
  const a = new Disk(), b = new Disk();
  const first = new NoteLinks(a, root);
  await first.link(book, "Left.md");
  await new NoteLinks(b, root).link(book, "Right.md");
  for (const [name, raw] of b.files) a.files.set(name, raw);
  await first.initialize();
  await assert.rejects(first.lookup(book));
  await first.link(book, "Right.md");
  assert.equal(await new NoteLinks(a, root).lookup(book), "Right.md");
});

test("offline recovery creates a separate v5 copy and refuses to overwrite it", async () => {
  const temp = await mkdtemp(join(tmpdir(), "pager-recovery-"));
  try {
    const disk = new Disk();
    const links = new NoteLinks(disk, root, legacy);
    await links.link(book, "Latest.md");
    for (const [path, raw] of disk.files) await writeFile(join(temp, path.split("/").pop()!), raw);
    const source = join(temp, "settings.json");
    const output = join(temp, "recovered.json");
    const settings = { version: 6, readingTypes: ["book"], recordFolder: root };
    await writeFile(source, JSON.stringify(settings));
    const run = () => execFileSync(process.execPath, ["--experimental-strip-types",
      "scripts/recover-note-links.mjs", source, temp, output], { stdio: "pipe" });
    run();
    const expected = { ...settings, version: 5, noteLinks: { ...legacy, [book]: "Latest.md" } };
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), expected);
    assert.throws(run);
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), expected);
    assert.deepEqual(JSON.parse(await readFile(source, "utf8")), settings);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("implicit folder upgrade retries safely and preserves newer note links", async () => {
  const disk = new Disk();
  const old = ".obsidian/plugins/pdf-pager-hz/records";
  const target = "99_assets/plugin-data/pdf-pager";
  await new NoteLinks(disk, target, {}, old).initialize();
  assert.equal(disk.files.size + disk.folders.size, 0);
  await new NoteLinks(disk, old, legacy).link(book, "Notes/Updated.md");
  const originals = [...disk.files];
  const current = new NoteLinks(disk, target, legacy, old);
  disk.partial = true;
  await assert.rejects(current.initialize());
  disk.partial = false;
  assert.equal(await current.lookup(book), "Notes/Updated.md");
  await current.link(book, "Notes/Latest.md");
  const count = disk.files.size;
  assert.equal(await new NoteLinks(disk, target, legacy, old).lookup(book), "Notes/Latest.md");
  assert.equal(disk.files.size, count);
  for (const [path, raw] of originals) assert.equal(disk.files.get(path), raw);
  assert.equal(await new NoteLinks(disk, root).lookup(book), undefined);
});
