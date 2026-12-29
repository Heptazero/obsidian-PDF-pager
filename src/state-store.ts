import { t } from "./i18n.ts";
import type { App } from "obsidian";
import {
  bookmarkPosition, mergeRecords, pathKey, type Bookmark, type DeviceRecord, type EpubLocation, type ReadingSession, type ReadingState,
} from "./reading-state.ts";

const PLUGIN_ID = "pdf-pager-hz";
export const DEFAULT_RECORD_FOLDER = "99_assets/plugin-data/pdf-pager";

export function pluginRecordFolder(app: App): string {
  return `${app.vault.configDir}/plugins/${PLUGIN_ID}/records`;
}

function safeFileStem(pdfPath: string): string {
  const fileName = pdfPath.normalize("NFC").split("/").pop() ?? "";
  const withoutControls = [...fileName.replace(/\.(pdf|epub)$/i, "").trim()]
    .map((character) => (character.codePointAt(0) ?? 0) < 32 ? "_" : character)
    .join("");
  const stem = withoutControls
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 48);
  return stem || "未命名PDF";
}

export function recordFileName(pdfPath: string, deviceId: string): string {
  const book = safeFileStem(pdfPath);
  const bookKey = pathKey(pdfPath);
  const deviceKey = pathKey(deviceId);
  return `${book}__${bookKey}__设备-${deviceKey}.json`;
}

function uid(): string {
  return typeof window !== "undefined" && window.crypto?.randomUUID
    ? window.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function deviceId(app: App): string {
  const key = `pdf-pager-hz:device:${app.vault.getName()}`;
  const previous: unknown = app.loadLocalStorage(key);
  if (typeof previous === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(previous)) return previous;
  const created = uid();
  app.saveLocalStorage(key, created);
  return created;
}

function parseRecord(raw: string): DeviceRecord | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as Partial<DeviceRecord>;
    if (record.version !== 1 || typeof record.pdfPath !== "string" || typeof record.deviceId !== "string") return null;
    return {
      ...record,
      version: 1,
      pdfPath: record.pdfPath,
      deviceId: record.deviceId,
      bookmarks: record.bookmarks ?? {},
      sessions: record.sessions ?? {},
    };
  } catch {
    return null;
  }
}

function latestTimestamp(record: DeviceRecord): number {
  return Math.max(
    record.progress?.updatedAt ?? 0,
    ...Object.values(record.bookmarks).map((item) => item.updatedAt),
    ...Object.values(record.sessions ?? {}).map((item) => item.updatedAt),
  );
}

function mergeDeviceRecords(first: DeviceRecord, second: DeviceRecord): DeviceRecord {
  const merged: DeviceRecord = {
    ...first,
    pdfPath: second.pdfPath,
    bookmarks: { ...first.bookmarks },
    sessions: { ...first.sessions },
  };
  if (second.progress && (!merged.progress || second.progress.updatedAt > merged.progress.updatedAt)) {
    merged.progress = second.progress;
  }
  for (const [id, bookmark] of Object.entries(second.bookmarks ?? {})) {
    if (!merged.bookmarks[id] || bookmark.updatedAt > merged.bookmarks[id].updatedAt) merged.bookmarks[id] = bookmark;
  }
  for (const [id, session] of Object.entries(second.sessions ?? {})) {
    if (!merged.sessions?.[id] || session.updatedAt > merged.sessions[id].updatedAt) {
      merged.sessions ??= {};
      merged.sessions[id] = session;
    }
  }
  return merged;
}

export interface StoredReadingSession extends ReadingSession {
  pdfPath: string;
  deviceId: string;
}

export class StateStore {
  private readonly device: string;
  private readonly app: App;
  private root: string;
  private own = new Map<string, DeviceRecord>();
  private pending = new Map<string, Promise<unknown>>();

  constructor(app: App, root?: string) {
    this.app = app;
    this.device = deviceId(app);
    this.root = root?.trim() || DEFAULT_RECORD_FOLDER;
  }

  private readRoots(): string[] {
    return [...new Set([this.root, pluginRecordFolder(this.app), DEFAULT_RECORD_FOLDER])];
  }

  private filePath(pdfPath: string, device = this.device, root = this.root): string {
    return `${root}/${recordFileName(pdfPath, device)}`;
  }

  private async rootRecords(
    root: string,
    accepts: (fileName: string) => boolean = () => true,
    requireReadable = false,
  ): Promise<Array<{ file: string; record: DeviceRecord }>> {
    if (!await this.app.vault.adapter.exists(root)) return [];
    const files = (await this.app.vault.adapter.list(root)).files.filter((file) => {
      const fileName = file.slice(root.length + 1);
      return file.endsWith(".json") && accepts(fileName);
    });
    const entries = await Promise.all(files.map(async (file) => {
      const record = await this.app.vault.adapter.read(file).then(parseRecord).catch(() => null);
      if (!record && requireReadable && /(?:^[0-9a-f]{16}-|__[0-9a-f]{16}__)/.test(file.slice(root.length + 1))) {
        throw new Error(t("源阅读记录无法读取，已停止切换目录"));
      }
      return record ? { file, record } : null;
    }));
    return entries.filter((entry): entry is { file: string; record: DeviceRecord } => entry !== null);
  }

  private async ensureFolder(path: string): Promise<void> {
    let current = "";
    for (const part of path.split("/").filter(Boolean)) {
      current = current ? `${current}/${part}` : part;
      if (!await this.app.vault.adapter.exists(current)) await this.app.vault.adapter.mkdir(current);
    }
  }

  private async ensureRoot(): Promise<void> {
    await this.ensureFolder(this.root);
  }

  private async records(pdfPath: string): Promise<DeviceRecord[]> {
    const normalizedPath = pdfPath.normalize("NFC");
    const key = pathKey(pdfPath);
    const accepts = (fileName: string) => fileName.startsWith(`${key}-`) || fileName.includes(`__${key}__设备-`);
    const batches = await Promise.all(this.readRoots().map((root) => this.rootRecords(root, accepts)));
    const newestByDevice = new Map<string, DeviceRecord>();
    for (const { record } of batches.flat()) {
      if (record.pdfPath.normalize("NFC") !== normalizedPath) continue;
      const current = newestByDevice.get(record.deviceId);
      newestByDevice.set(record.deviceId, current ? mergeDeviceRecords(current, record) : record);
    }
    return [...newestByDevice.values()];
  }

  async readingSessions(): Promise<StoredReadingSession[]> {
    const newest = new Map<string, StoredReadingSession>();
    for (const root of this.readRoots()) {
      for (const { record } of await this.rootRecords(root)) {
        for (const session of Object.values(record.sessions ?? {})) {
          const stored = { ...session, pdfPath: record.pdfPath, deviceId: record.deviceId };
          const previous = newest.get(session.id);
          if (!previous || stored.updatedAt > previous.updatedAt) newest.set(session.id, stored);
        }
      }
    }
    return [...newest.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  async load(pdfPath: string): Promise<ReadingState> {
    const records = await this.records(pdfPath);
    const current = records.find((record) => record.deviceId === this.device);
    if (current) {
      this.own.set(pdfPath, current);
      const currentPath = this.filePath(pdfPath);
      if (!await this.app.vault.adapter.exists(currentPath)) {
        await this.ensureRoot();
        await this.app.vault.adapter.write(currentPath, JSON.stringify(current, null, 2) + "\n");
      }
    }
    return mergeRecords(records);
  }

  private async localRecord(pdfPath: string): Promise<DeviceRecord> {
    const cached = this.own.get(pdfPath);
    if (cached) return cached;
    await this.load(pdfPath);
    return this.own.get(pdfPath) ?? { version: 1, pdfPath, deviceId: this.device, bookmarks: {}, sessions: {} };
  }

  private serialize<T>(pdfPath: string, job: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(pdfPath) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(job);
    this.pending.set(pdfPath, next);
    void next.finally(() => {
      if (this.pending.get(pdfPath) === next) this.pending.delete(pdfPath);
    }).catch(() => undefined);
    return next;
  }

  private async edit(pdfPath: string, change: (record: DeviceRecord, now: number, peers: DeviceRecord[]) => void): Promise<ReadingState> {
    return this.serialize(pdfPath, async () => {
      const record = await this.localRecord(pdfPath);
      const peers = await this.records(pdfPath);
      const now = Math.max(Date.now(), latestTimestamp(record) + 1, ...peers.map((peer) => latestTimestamp(peer) + 1));
      change(record, now, peers);
      await this.ensureRoot();
      await this.app.vault.adapter.write(this.filePath(pdfPath), JSON.stringify(record, null, 2) + "\n");
      this.own.set(pdfPath, record);
      return this.load(pdfPath);
    });
  }

  recordProgress(pdfPath: string, page: number, position = 0): Promise<ReadingState> {
    return this.edit(pdfPath, (record, now) => { record.progress = { page, position, updatedAt: now }; });
  }

  recordEpubProgress(path: string, location: EpubLocation): Promise<ReadingState> {
    return this.edit(path, (record, now) => {
      record.progress = { page: 1, updatedAt: now, epub: { ...location } };
    });
  }

  addEpubBookmark(path: string, location: EpubLocation): Promise<ReadingState> {
    return this.writeBookmark(path, {
      page: 1,
      label: `${location.chapter} · ${location.estimated ? "≈" : ""}${(location.percentage * 100).toFixed(1)}%`,
      epub: { ...location },
    });
  }

  addBookmark(pdfPath: string, page: number): Promise<ReadingState> {
    return this.writeBookmark(pdfPath, { page, label: t("第 {0} 页", page) });
  }

  toggleBookmark(pdfPath: string, page: number): Promise<ReadingState> {
    return this.writeBookmark(pdfPath, { page, label: t("第 {0} 页", page) }, true);
  }

  private writeBookmark(path: string, location: Pick<Bookmark, "page" | "epub" | "label">, toggle = false): Promise<ReadingState> {
    const position = bookmarkPosition(location);
    return this.edit(path, (record, now, peers) => {
      const existing = mergeRecords([...peers, record], true).bookmarks
        .filter((item) => bookmarkPosition(item) === position);
      if (existing.length) {
        if (toggle) {
          for (const item of existing) record.bookmarks[item.id] = { ...item, updatedAt: now, deleted: true };
        }
      } else {
        record.bookmarks[position] = { ...location, id: position, updatedAt: now, createdAt: Date.now() };
      }
    });
  }

  deleteBookmark(pdfPath: string, bookmark: Bookmark): Promise<ReadingState> {
    return this.edit(pdfPath, (record, now, peers) => {
      const position = bookmarkPosition(bookmark);
      for (const item of mergeRecords([...peers, record], true).bookmarks) {
        if (bookmarkPosition(item) === position) record.bookmarks[item.id] = { ...item, updatedAt: now, deleted: true };
      }
    });
  }

  async upsertReadingSession(pdfPath: string, session: ReadingSession): Promise<void> {
    await this.edit(pdfPath, (record, now) => {
      record.sessions ??= {};
      const previous = record.sessions[session.id];
      const next = { ...session, updatedAt: Math.max(session.updatedAt, now) };
      if (!previous || next.updatedAt >= previous.updatedAt) record.sessions[session.id] = next;
    });
  }

  followFolderRename(oldFolder: string, newFolder: string): string | null {
    if (this.root !== oldFolder && !this.root.startsWith(oldFolder + "/")) return null;
    this.root = newFolder + this.root.slice(oldFolder.length);
    return this.root;
  }

  // Only an absent destination can be treated as an empty record. A sync
  // provider can list an existing file before its contents are readable.
  private async writeMigratedRecord(destination: string, incoming: DeviceRecord): Promise<DeviceRecord> {
    const adapter = this.app.vault.adapter;
    let merged = incoming;
    if (await adapter.exists(destination)) {
      const existing = parseRecord(await adapter.read(destination));
      if (!existing || existing.deviceId !== incoming.deviceId
        || existing.pdfPath.normalize("NFC") !== incoming.pdfPath.normalize("NFC")) {
        throw new Error(t("目标阅读记录无效或不匹配，已停止迁移"));
      }
      merged = mergeDeviceRecords(existing, incoming);
    }
    const contents = JSON.stringify(merged, null, 2) + "\n";
    await adapter.write(destination, contents);
    if (await adapter.read(destination) !== contents) {
      throw new Error(t("无法确认目标阅读记录已保存，已保留原记录"));
    }
    return merged;
  }

  async setRoot(root: string, beforeSwitch?: () => Promise<void>): Promise<number> {
    await Promise.all([...this.pending.values()].map((pending) => pending.catch(() => undefined)));
    if (root === this.root) return 0;
    const sourceRoots = this.readRoots();
    const records = new Map<string, DeviceRecord>();
    for (const source of sourceRoots) {
      for (const { record } of await this.rootRecords(source, undefined, true)) {
        const key = `${record.pdfPath.normalize("NFC")}\0${record.deviceId}`;
        const current = records.get(key);
        records.set(key, current ? mergeDeviceRecords(current, record) : record);
      }
    }
    const nextOwn = new Map<string, DeviceRecord>();
    if (records.size) await this.ensureFolder(root);
    for (const record of records.values()) {
      const destination = this.filePath(record.pdfPath, record.deviceId, root);
      const merged = await this.writeMigratedRecord(destination, record);
      if (record.deviceId === this.device) nextOwn.set(record.pdfPath, merged);
    }
    await beforeSwitch?.();
    this.root = root;
    for (const [pdfPath, record] of nextOwn) this.own.set(pdfPath, record);
    return records.size;
  }

  async migrateReadableFileNames(): Promise<number> {
    await Promise.all([...this.pending.values()].map((pending) => pending.catch(() => undefined)));
    let migrated = 0;
    for (const root of this.readRoots()) {
      for (const { file, record } of await this.rootRecords(root)) {
        const destination = this.filePath(record.pdfPath, record.deviceId, root);
        // Never move a sync conflict or a different book that happens to
        // contain a valid record. Only migrate the known legacy filename.
        if (file !== `${root}/${pathKey(record.pdfPath)}-${record.deviceId}.json`) continue;
        try {
          const merged = await this.writeMigratedRecord(destination, record);
          await this.app.vault.adapter.remove(file);
          if (root === this.root && record.deviceId === this.device) this.own.set(record.pdfPath, merged);
          migrated += 1;
        } catch { /* Keep the original file if migration cannot finish. */ }
      }
    }
    return migrated;
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    await this.pending.get(oldPath)?.catch(() => undefined);
    const records = await this.records(oldPath);
    if (records.length === 0) return;
    await this.ensureRoot();
    for (const record of records) {
      const to = this.filePath(newPath, record.deviceId);
      const renamed = await this.writeMigratedRecord(to, { ...record, pdfPath: newPath });
      for (const root of this.readRoots()) {
        for (const entry of await this.rootRecords(root)) {
          if (entry.file !== to && entry.record.deviceId === record.deviceId
            && entry.record.pdfPath.normalize("NFC") === oldPath.normalize("NFC")) {
            await this.app.vault.adapter.remove(entry.file);
          }
        }
      }
      if (record.deviceId === this.device) this.own.set(newPath, renamed);
    }
    this.own.delete(oldPath);
  }

  async renamePrefix(oldFolder: string, newFolder: string): Promise<void> {
    const paths = new Set<string>();
    for (const root of this.readRoots()) {
      for (const { record } of await this.rootRecords(root)) {
        if (record.pdfPath.startsWith(oldFolder + "/")) paths.add(record.pdfPath);
      }
    }
    for (const path of paths) await this.rename(path, newFolder + path.slice(oldFolder.length));
  }
}
