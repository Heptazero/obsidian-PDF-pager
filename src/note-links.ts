import type { DataAdapter } from "obsidian";
import { t } from "./i18n.ts";
import { pathKey } from "./reading-state.ts";

type Changes = Record<string, string | null>;
type LinkAdapter = Pick<DataAdapter, "list" | "read" | "write" | "exists" | "mkdir" | "rename">;
interface Entry { name: string; revision: number; changes: Changes; raw: string }

const FOLDER = "pager-note-links";
const NAME = /^links-(\d+)-[a-z0-9-]+\.json$/;
const invalid = () => new Error(t("书籍关联记录无效，已保留原文件"));

function relative(path: string): boolean {
  return !!path && !/^(?:[/\\]|[a-z]+:)/i.test(path) && !path.split(/[/\\]/).includes("..");
}

function checked(value: unknown, tombstones: boolean): Changes {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const entries = Object.entries(value);
  for (const [book, note] of entries) {
    if (!relative(book) || !/\.(pdf|epub)$/i.test(book)) throw invalid();
    if (tombstones && note === null) continue;
    if (typeof note !== "string" || !relative(note) || !/\.md$/i.test(note)) throw invalid();
  }
  return Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

function uniqueId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
}

function entry(revision: number, values: Changes): Entry {
  const changes = checked(values, revision > 0);
  const raw = JSON.stringify({ version: 1, revision, changes }, null, 2) + "\n";
  // Import the same legacy map once. Independent edits never replace another device's file.
  const id = revision === 0 ? pathKey(raw) : uniqueId();
  return { name: `links-${revision}-${id}.json`, revision, changes, raw };
}

function decode(name: string, raw: string): Entry {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  if (!value || typeof value !== "object") throw invalid();
  const data = value as { version?: number; revision?: number; changes?: unknown };
  const revision = Number(NAME.exec(name)?.[1]);
  if (data.version !== 1 || !Number.isSafeInteger(revision) || revision !== data.revision) throw invalid();
  const changes = checked(data.changes, revision > 0);
  if (revision === 0 && entry(0, changes).name !== name) throw invalid();
  return { name, revision, changes, raw };
}

function replay(entries: Map<string, Entry>) {
  const links = new Map<string, string>();
  const conflicts = new Set<string>();
  const revisions = new Map<string, number>();
  for (const { revision, changes } of entries.values()) {
    for (const [book, note] of Object.entries(changes)) {
      const last = revisions.get(book) ?? -1;
      if (revision < last) continue;
      if (revision === last && links.get(book) !== (note ?? undefined)) {
        // Never choose a settlement destination by random filename order.
        conflicts.add(book);
        links.delete(book);
        continue;
      }
      if (revision > last) conflicts.delete(book);
      revisions.set(book, revision);
      if (note === null || conflicts.has(book)) links.delete(book);
      else links.set(book, note);
    }
  }
  return { links, conflicts };
}

export function replayNoteLinks(files: Map<string, string>): Record<string, string> {
  const entries = new Map<string, Entry>();
  for (const [name, raw] of files) {
    if (name.startsWith("links-") && name.endsWith(".json")) entries.set(name, decode(name, raw));
  }
  const { links, conflicts } = replay(entries);
  if (conflicts.size) throw new Error(t("书籍关联有冲突，请重新选择笔记"));
  return Object.fromEntries(links);
}

export class NoteLinks {
  private readonly adapter: LinkAdapter;
  private root: string;
  private readonly legacy: unknown;
  private entries = new Map<string, Entry>();
  private links = new Map<string, string>();
  private pending: Promise<void> = Promise.resolve();
  private ready = false;
  private conflicts = new Set<string>();

  private importRoot?: string;

  constructor(adapter: LinkAdapter, root: string, legacy?: unknown, importRoot?: string) {
    this.importRoot = importRoot !== root ? importRoot : undefined;
    this.adapter = adapter;
    this.root = root;
    this.legacy = legacy;
  }

  private run(job: () => Promise<void>): Promise<void> {
    const task = this.pending.then(job);
    this.pending = task.catch(() => undefined);
    return task;
  }

  private async read(root: string): Promise<Map<string, Entry>> {
    const folder = root + "/" + FOLDER;
    const result = new Map<string, Entry>();
    if (!await this.adapter.exists(folder)) return result;
    for (const file of (await this.adapter.list(folder)).files) {
      const name = file.slice(folder.length + 1);
      if (!name.startsWith("links-") || !name.endsWith(".json")) continue;
      const raw = await this.adapter.read(file);
      result.set(name, decode(name, raw));
    }
    return result;
  }

  private async append(root: string, item: Entry): Promise<void> {
    let folder = "";
    for (const part of (root + "/" + FOLDER).split("/")) {
      folder = folder ? folder + "/" + part : part;
      if (!await this.adapter.exists(folder)) await this.adapter.mkdir(folder);
    }
    const path = folder + "/" + item.name;
    if (!await this.adapter.exists(path)) {
      const staged = path + "." + uniqueId() + ".pending";
      await this.adapter.write(staged, item.raw);
      if (await this.adapter.read(staged) !== item.raw) throw invalid();
      if (!await this.adapter.exists(path)) await this.adapter.rename(staged, path);
    }
    if (await this.adapter.read(path) !== item.raw) throw invalid();
  }

  private activate(entries: Map<string, Entry>): void {
    this.entries = entries;
    const { links, conflicts } = replay(entries);
    this.links = links;
    this.conflicts = conflicts;
    this.ready = true;
  }

  private async refresh(): Promise<void> {
    this.ready = false;
    const entries = await this.read(this.root);
    // A temporary sync gap must not become permission to discard existing links.
    for (const [name, old] of this.entries) {
      if (entries.get(name)?.raw !== old.raw) throw invalid();
    }
    // An unset folder previously used the plugin directory. Keep its revision history intact.
    if (this.importRoot) {
      await this.copyEntries(await this.read(this.importRoot), this.root, entries);
      this.importRoot = undefined;
    }
    if (this.legacy !== undefined) {
      const changes = checked(this.legacy, false);
      if (Object.keys(changes).length) {
        const item = entry(0, changes);
        if (!entries.has(item.name)) await this.append(this.root, item);
        else if (entries.get(item.name)?.raw !== item.raw) throw invalid();
        entries.set(item.name, item);
      }
    }
    this.activate(entries);
  }

  initialize(): Promise<void> { return this.run(() => this.refresh()); }

  async lookup(book: string): Promise<string | undefined> {
    await this.pending;
    if (!this.ready) await this.initialize();
    if (this.conflicts.has(book)) throw new Error(t("书籍关联有冲突，请重新选择笔记"));
    return this.links.get(book);
  }

  private async change(changes: Changes): Promise<void> {
    if (!Object.keys(changes).length) return;
    let revision = 1;
    for (const item of this.entries.values()) revision = Math.max(revision, item.revision + 1);
    if (!Number.isSafeInteger(revision)) throw invalid();
    const item = entry(revision, changes);
    await this.append(this.root, item);
    this.activate(new Map(this.entries).set(item.name, item));
  }

  link(book: string, note: string): Promise<void> {
    return this.run(async () => {
      await this.refresh();
      if (this.links.get(book) !== note) await this.change({ [book]: note });
    });
  }

  followRoot(root: string): void { this.root = root; }

  rename(from: string, to: string, folder: boolean): Promise<void> {
    return this.run(async () => {
      await this.refresh();
      const moved = (path: string) => path === from || (folder && path.startsWith(from + "/"))
        ? to + path.slice(from.length) : path;
      const changes: Changes = {};
      for (const [book, note] of this.links) {
        const nextBook = moved(book);
        const nextNote = moved(note);
        if (book === nextBook && note === nextNote) continue;
        if (nextBook !== book) {
          if (this.conflicts.has(nextBook) || (this.links.has(nextBook) && this.links.get(nextBook) !== nextNote)) throw invalid();
          changes[book] = null;
        }
        changes[nextBook] = nextNote;
      }
      await this.change(changes);
    });
  }

  private async copyEntries(source: Map<string, Entry>, root: string, next: Map<string, Entry>): Promise<void> {
    for (const [name, item] of source) {
      if (next.has(name) && next.get(name)?.raw !== item.raw) throw invalid();
      if (!next.has(name)) await this.append(root, item);
      next.set(name, item);
    }
  }

  copyTo(root: string, commit: () => Promise<void>): Promise<void> {
    return this.run(async () => {
      await this.refresh();
      const next = await this.read(root);
      await this.copyEntries(this.entries, root, next);
      await commit();
      this.root = root;
      this.activate(next);
    });
  }
}
