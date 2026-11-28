import { t } from "./i18n.ts";
import { pathKey, type ReadingSession } from "./reading-state.ts";
import type { StoredReadingSession } from "./state-store.ts";
import { epubRange } from "./epub-state.ts";

export interface BookDaySummary {
  day: string;
  pdfPath: string;
  durationMs: number;
  startPage: number;
  endPage: number;
  minPage: number;
  maxPage: number;
  sessions: StoredReadingSession[];
}

export const UNCLASSIFIED_READING_TYPE = "__unclassified__";

export function normalizeReadingTypeName(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized === UNCLASSIFIED_READING_TYPE || normalized === "*" ? "" : normalized;
}

export function normalizeReadingTypes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    const type = normalizeReadingTypeName(item);
    const key = type.toLocaleLowerCase();
    if (!type || seen.has(key)) continue;
    seen.add(key);
    result.push(type);
  }
  return result;
}

export function readingTypeValues(value: unknown): string[] {
  return normalizeReadingTypes(Array.isArray(value) ? value : [value]);
}

export function readingType(value: unknown): string {
  return readingTypeValues(value)[0] ?? UNCLASSIFIED_READING_TYPE;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function localDayKey(timestamp = Date.now(), dayEndMinutes = 0): string {
  const date = new Date(timestamp);
  const cutoff = Math.max(0, Math.min(1439, Math.round(dayEndMinutes)));
  if (date.getHours() * 60 + date.getMinutes() < cutoff) date.setDate(date.getDate() - 1);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function shiftDay(day: string, amount: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return localDayKey(new Date(year, month - 1, date + amount, 12).getTime());
}

export function weekDays(day: string): string[] {
  const [year, month, date] = day.split("-").map(Number);
  const value = new Date(year, month - 1, date, 12);
  const mondayOffset = (value.getDay() + 6) % 7;
  const monday = localDayKey(new Date(year, month - 1, date - mondayOffset, 12).getTime());
  return Array.from({ length: 7 }, (_, index) => shiftDay(monday, index));
}

export function monthDays(day: string): string[] {
  const [year, month, date] = day.split("-").map(Number);
  return Array.from({ length: date }, (_, index) => localDayKey(new Date(year, month - 1, index + 1, 12).getTime()));
}

export function mergeNearbySessions(sessions: StoredReadingSession[], gapMinutes: number): StoredReadingSession[] {
  const ordered = [...sessions].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  if (gapMinutes <= 0 || ordered.length < 2) return ordered;
  const maxGapMs = gapMinutes * 60_000;
  const merged: StoredReadingSession[] = [];
  for (const session of ordered) {
    const previous = merged[merged.length - 1];
    if (!previous || session.startedAt - previous.endedAt > maxGapMs) {
      merged.push({ ...session });
      continue;
    }
    const nextEndsLater = session.endedAt >= previous.endedAt;
    previous.id = `${previous.id}+${session.id}`;
    previous.deviceId = previous.deviceId === session.deviceId ? previous.deviceId : "merged";
    previous.endedAt = Math.max(previous.endedAt, session.endedAt);
    previous.durationMs += session.durationMs;
    if (nextEndsLater) {
      previous.endPage = session.endPage;
      previous.endLocation = session.endLocation;
    }
    previous.minPage = Math.min(previous.minPage, session.minPage);
    previous.maxPage = Math.max(previous.maxPage, session.maxPage);
    previous.updatedAt = Math.max(previous.updatedAt, session.updatedAt);
  }
  return merged;
}

export function aggregateReadingSessions(sessions: StoredReadingSession[], mergeGapMinutes = 0): BookDaySummary[] {
  const groups = new Map<string, StoredReadingSession[]>();
  for (const session of sessions) {
    if (!session.day || !session.pdfPath || !Number.isFinite(session.durationMs) || session.durationMs <= 0) continue;
    const key = `${session.day}\0${session.pdfPath.normalize("NFC")}`;
    const group = groups.get(key) ?? [];
    group.push(session);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([key, group]) => {
    const mergedSessions = mergeNearbySessions(group, mergeGapMinutes);
    const first = mergedSessions[0];
    const last = mergedSessions[mergedSessions.length - 1];
    return {
      day: key.slice(0, key.indexOf("\0")),
      pdfPath: first.pdfPath,
      durationMs: mergedSessions.reduce((total, session) => total + session.durationMs, 0),
      startPage: first.startPage,
      endPage: last.endPage,
      minPage: Math.min(...mergedSessions.map((session) => session.minPage)),
      maxPage: Math.max(...mergedSessions.map((session) => session.maxPage)),
      sessions: mergedSessions,
    };
  }).sort((a, b) => b.day.localeCompare(a.day) || b.durationMs - a.durationMs || a.pdfPath.localeCompare(b.pdfPath));
}

export function formatDuration(durationMs: number): string {
  if (durationMs <= 0) return t("0 分钟");
  const minutes = Math.max(1, Math.round(durationMs / 60_000));
  if (minutes < 60) return t("{0} 分钟", minutes);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? t("{0} 小时 {1} 分钟", hours, rest) : t("{0} 小时", hours);
}

export function formatHourToken(durationMs: number): string {
  const rounded = Math.max(0.1, Math.round(durationMs / 360_000) / 10);
  return Number.isInteger(rounded) ? `${rounded}h` : `${rounded.toFixed(1)}h`;
}

export function pageRange(summary: Pick<BookDaySummary, "startPage" | "endPage">): string {
  return summary.startPage === summary.endPage
    ? `[${summary.startPage}]`
    : `[${summary.startPage}-${summary.endPage}]`;
}

export function settlementMarker(day: string, pdfPath: string): string {
  return `<!-- pdf-pager:${day}:${pathKey(pdfPath)} -->`;
}

export function settlementBlockId(day: string, pdfPath: string): string {
  return `pdf-pager-${day.replace(/-/g, "")}-${pathKey(pdfPath)}`;
}

export function settlementLine(summary: BookDaySummary): string {
  const monthDay = summary.day.slice(5).replace("-", "");
  const location = summary.pdfPath.toLowerCase().endsWith(".epub")
    ? `[${readingRange(summary)}]` : pageRange(summary);
  return `- ${monthDay} ${location} [${formatHourToken(summary.durationMs)}] ${settlementMarker(summary.day, summary.pdfPath)} ^${settlementBlockId(summary.day, summary.pdfPath)}`;
}

export function readingRange(summary: BookDaySummary): string {
  if (!summary.pdfPath.toLowerCase().endsWith(".epub")) return t("{0} 页", pageRange(summary).slice(1, -1).replace("-", "–"));
  return epubRange(summary.sessions[0]?.startLocation, summary.sessions[summary.sessions.length - 1]?.endLocation);
}

export type SettlementStatus = "unsettled" | "outdated" | "settled";

export function settlementStatus(content: string, summary: BookDaySummary): SettlementStatus {
  if (content.includes(settlementLine(summary))) return "settled";
  if (content.includes(settlementMarker(summary.day, summary.pdfPath))) return "outdated";
  return "unsettled";
}

export interface SettlementUpdate {
  content: string;
  line: string;
  changed: boolean;
}

/** Update only the top-level daily row. Indented thoughts below it stay untouched. */
export function upsertDailySettlement(content: string, summary: BookDaySummary): SettlementUpdate {
  const line = settlementLine(summary);
  const marker = settlementMarker(summary.day, summary.pdfPath);
  const monthDay = summary.day.slice(5).replace("-", "");
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let logStart = lines.findIndex((value) => /^##\s+log\s*$/i.test(value.trim()));
  if (logStart < 0) {
    const separator = lines.length && lines[lines.length - 1] === "" ? [] : [""];
    lines.push(...separator, "## log", "", line);
    const updated = lines.join(newline);
    return { content: updated, line, changed: updated !== content };
  }
  let logEnd = lines.findIndex((value, index) => index > logStart && /^##\s+/.test(value));
  if (logEnd < 0) logEnd = lines.length;
  const managed = lines.findIndex((value, index) => index > logStart && index < logEnd && value.includes(marker));
  if (managed >= 0) {
    const changed = lines[managed] !== line;
    lines[managed] = line;
    return { content: lines.join(newline), line, changed };
  }

  const dayPattern = new RegExp(`^-\\s*${monthDay}(?=\\s|\\[|$)`);
  const sameDay = lines.findIndex((value, index) => index > logStart && index < logEnd && dayPattern.test(value));
  if (sameDay >= 0) {
    const tail = lines[sameDay]
      .replace(dayPattern, "")
      .replace(/\[\s*\+?\s*(?:\d+(?:\.\d+)?\s*-\s*)?\d+(?:\.\d+)?\s*h?\s*\]/gi, "")
      .replace(/<!--\s*(?:pdf-pager|btl):[^>]+-->/gi, "")
      .replace(/\[EPUB[^\]]*\]/g, "")
      .trim();
    const adopted = tail ? `${line} ${tail}` : line;
    const changed = lines[sameDay] !== adopted;
    lines[sameDay] = adopted;
    return { content: lines.join(newline), line: adopted, changed };
  }

  while (logEnd > logStart + 1 && lines[logEnd - 1] === "") logEnd -= 1;
  lines.splice(logEnd, 0, line);
  return { content: lines.join(newline), line, changed: true };
}

export function createReadingSession(id: string, day: string, timestamp: number, page: number): ReadingSession {
  return {
    id, day, startedAt: timestamp, endedAt: timestamp, durationMs: 0,
    startPage: page, endPage: page, minPage: page, maxPage: page, updatedAt: timestamp,
  };
}
