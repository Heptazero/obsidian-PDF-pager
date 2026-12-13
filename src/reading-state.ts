export interface EpubLocation {
  cfi: string;
  percentage: number;
  estimated?: true;
  chapter: string;
}

export interface Progress {
  page: number;
  /** Relative vertical reading location within a PDF page (0–1). */
  position?: number;
  updatedAt: number;
  epub?: EpubLocation;
}

export interface Bookmark {
  id: string;
  page: number;
  label: string;
  updatedAt: number;
  createdAt?: number;
  deleted?: boolean;
  epub?: EpubLocation;
}

export interface ReadingSession {
  id: string;
  /** Local calendar day on the device that recorded the session. */
  day: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  startPage: number;
  endPage: number;
  minPage: number;
  maxPage: number;
  updatedAt: number;
  startLocation?: EpubLocation;
  endLocation?: EpubLocation;
}

export interface DeviceRecord {
  version: 1;
  pdfPath: string;
  deviceId: string;
  progress?: Progress;
  bookmarks: Record<string, Bookmark>;
  sessions?: Record<string, ReadingSession>;
}

export interface ReadingState {
  progress?: Progress;
  bookmarks: Bookmark[];
}

export function clampPage(page: number, total: number): number {
  return Math.max(1, Math.min(Math.trunc(page), Math.max(1, Math.trunc(total))));
}

/** Two independent 32-bit hashes keep vault-relative paths out of filenames. */
export function pathKey(path: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const char of path.normalize("NFC")) {
    const code = char.codePointAt(0) ?? 0;
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

export function bookmarkPosition(bookmark: Pick<Bookmark, "page" | "epub">): string {
  return bookmark.epub ? `epub:${bookmark.epub.cfi}` : `pdf:${bookmark.page}`;
}

export function mergeRecords(records: DeviceRecord[], includeDuplicates = false): ReadingState {
  let progress: Progress | undefined;
  const bookmarks = new Map<string, Bookmark>();
  for (const record of records) {
    if (record.progress && (!progress || record.progress.updatedAt > progress.updatedAt)) {
      progress = record.progress;
    }
    for (const bookmark of Object.values(record.bookmarks ?? {})) {
      const previous = bookmarks.get(bookmark.id);
      if (!previous || bookmark.updatedAt > previous.updatedAt) bookmarks.set(bookmark.id, bookmark);
    }
  }
  const visible = [...bookmarks.values()].filter((bookmark) => !bookmark.deleted);
  const positions = new Map<string, Bookmark>();
  for (const bookmark of visible) {
    const key = bookmarkPosition(bookmark);
    const previous = positions.get(key);
    if (!previous || (bookmark.createdAt ?? bookmark.updatedAt) < (previous.createdAt ?? previous.updatedAt)) {
      positions.set(key, bookmark);
    }
  }
  return {
    progress,
    bookmarks: (includeDuplicates ? visible : [...positions.values()])
      .sort((a, b) => a.page - b.page || a.label.localeCompare(b.label)),
  };
}

export function shouldRecordPage(
  focused: boolean,
  restoring: boolean,
  armed: boolean,
  page: number,
  lastPage: number
): boolean {
  return focused && !restoring && armed && Number.isInteger(page) && page > 0 && page !== lastPage;
}

export function shouldRecordLocation(
  focused: boolean, restoring: boolean, armed: boolean,
  page: number, lastPage: number, position: number, lastPosition: number,
): boolean {
  return focused && !restoring && armed && Number.isInteger(page) && page > 0
    && (page !== lastPage || Math.abs(position - lastPosition) > 0.001);
}

export function shouldRestoreProgress(explicitTarget: boolean, userInteracted: boolean, progress?: Progress): boolean {
  return !!progress && !explicitTarget && !userInteracted;
}
