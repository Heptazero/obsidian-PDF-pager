import { t, uiLocale } from "./i18n.ts";
import { FuzzySuggestModal, ItemView, Modal, Notice, TFile, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import {
  aggregateReadingSessions, formatDuration, localDayKey, monthDays, normalizeReadingTypeName, normalizeReadingTypes,
  readingRange, readingType, readingTypeValues, settlementStatus, shiftDay, UNCLASSIFIED_READING_TYPE, weekDays,
  type BookDaySummary, type SettlementStatus,
} from "./reading-log.ts";
import type { StateStore } from "./state-store.ts";
import { epubRange } from "./epub-state.ts";

export const READING_LOG_VIEW = "pdf-pager-reading-log";

export interface SettlementResult {
  settled: TFile[];
  unresolved: BookDaySummary[];
}

export interface ReadingLogHost {
  app: App;
  store: StateStore;
  resolveReadingNote(pdfPath: string): Promise<TFile | null>;
  linkReadingNote(pdfPath: string, note: TFile): Promise<void>;
  settleReadingDay(day: string, pdfPaths?: string[]): Promise<SettlementResult>;
  openReadingNote(note: TFile, day?: string, pdfPath?: string): Promise<void>;
  openPdf(pdfPath: string): Promise<void>;
  getReadingTypes(): string[];
  addReadingType(value: string): Promise<string>;
  setReadingNoteType(note: TFile, value: string | null): Promise<void>;
  renameReadingType(previous: string, value: string, notes: TFile[]): Promise<string>;
  deleteReadingType(value: string, notes: TFile[]): Promise<void>;
  getReadingLogPreferences(): { sessionMergeMinutes: number; dayEndMinutes: number; mobileLogBottomPadding: number };
}

interface ResolvedSummary {
  summary: BookDaySummary;
  note: TFile | null;
  status: SettlementStatus | "unlinked";
  type: string;
}

function fileName(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.replace(/\.(pdf|epub)$/i, "");
}

function bookHue(path: string): number {
  let hash = 0;
  for (const char of path.normalize("NFC")) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x45d9f3b);
  return Math.abs(hash) % 360;
}

function clock(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function dayLabel(day: string): string {
  return new Intl.DateTimeFormat(uiLocale(), { month: "short", day: "numeric", weekday: "short" })
    .format(new Date(`${day}T12:00:00`));
}

function statusLabel(status: ResolvedSummary["status"]): string {
  if (status === "settled") return t("已结算");
  if (status === "outdated") return t("需更新");
  if (status === "unlinked") return t("未关联");
  return t("未结算");
}

function typeLabel(type: string): string {
  if (type === UNCLASSIFIED_READING_TYPE) return t("未分类");
  return type;
}

class NoteSuggestModal extends FuzzySuggestModal<TFile> {
  private files: TFile[];

  constructor(app: App, private pdfPath: string, private onChoose: (note: TFile) => void) {
    super(app);
    this.setPlaceholder(t("为 {0} 选择书籍笔记", fileName(pdfPath)));
    this.files = app.vault.getMarkdownFiles().sort((a, b) => {
      const aBook = a.path.startsWith("20_self/25_record/") ? 0 : 1;
      const bBook = b.path.startsWith("20_self/25_record/") ? 0 : 1;
      return aBook - bBook || a.basename.localeCompare(b.basename);
    });
  }

  getItems(): TFile[] { return this.files; }
  getItemText(item: TFile): string { return `${item.basename}  ${item.path}`; }
  onChooseItem(item: TFile): void { this.onChoose(item); }
}

type TypeChoice = { kind: "type"; value: string } | { kind: "clear" } | { kind: "create" };

class TypeSuggestModal extends FuzzySuggestModal<TypeChoice> {
  private choices: TypeChoice[];

  constructor(app: App, types: string[], current: string, private choose: (choice: TypeChoice) => void) {
    super(app);
    this.setPlaceholder(t("模糊搜索或选择 type"));
    const ordered = [...types].sort((a, b) => {
      if (a === current) return -1;
      if (b === current) return 1;
      return typeLabel(a).localeCompare(typeLabel(b), uiLocale());
    });
    this.choices = [
      ...ordered.map((value): TypeChoice => ({ kind: "type", value })),
      { kind: "clear" },
      { kind: "create" },
    ];
  }

  getItems(): TypeChoice[] { return this.choices; }
  getItemText(choice: TypeChoice): string {
    if (choice.kind === "clear") return t("未分类  移除 type 属性");
    if (choice.kind === "create") return t("＋ 新建 type");
    return `${typeLabel(choice.value)}  ${choice.value}`;
  }
  onChooseItem(choice: TypeChoice): void { this.choose(choice); }
}

class TypeNameModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private initialValue: string,
    private help: string,
    private submit: (value: string) => Promise<void>,
  ) { super(app); }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.createEl("h3", { text: this.title });
    const form = this.contentEl.createEl("form", { cls: "pdf-pager-type-name-form" });
    const input = form.createEl("input", {
      cls: "pdf-pager-type-name-input",
      type: "text",
      value: this.initialValue,
      attr: { placeholder: t("例如 book、paper"), "aria-label": this.title, maxlength: "40" },
    });
    form.createDiv({ cls: "pdf-pager-type-name-help", text: this.help });
    const actions = form.createDiv("pdf-pager-type-modal-actions");
    const cancel = actions.createEl("button", { text: t("取消"), attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());
    const save = actions.createEl("button", { cls: "mod-cta", text: t("保存"), attr: { type: "submit" } });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      save.disabled = true;
      void this.submit(input.value).then(() => this.close()).catch((error) => {
        save.disabled = false;
        new Notice(String(error instanceof Error ? error.message : error));
      });
    });
    window.setTimeout(() => { input.focus(); input.select(); }, 0);
  }
}

class TypeDeleteModal extends Modal {
  constructor(
    app: App,
    private type: string,
    private noteCount: number,
    private confirmDelete: () => Promise<void>,
  ) { super(app); }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.createEl("h3", { text: t("删除“{0}”？", typeLabel(this.type)) });
    this.contentEl.createDiv({
      cls: "pdf-pager-type-delete-message",
      text: this.noteCount > 0
        ? t("会从 {0} 篇已关联笔记中移除 type 属性，阅读记录不会删除。", this.noteCount)
        : t("只会删除这个自定义类型，阅读记录不会删除。"),
    });
    const actions = this.contentEl.createDiv("pdf-pager-type-modal-actions");
    const cancel = actions.createEl("button", { text: t("取消") });
    cancel.addEventListener("click", () => this.close());
    const remove = actions.createEl("button", { cls: "mod-warning", text: t("删除") });
    remove.addEventListener("click", () => {
      remove.disabled = true;
      void this.confirmDelete().then(() => this.close()).catch((error) => {
        remove.disabled = false;
        new Notice(String(error instanceof Error ? error.message : error));
      });
    });
  }
}

interface TypeManagerEntry { value: string; noteCount: number }

function fuzzyContains(value: string, query: string): boolean {
  const haystack = value.toLocaleLowerCase();
  const needle = query.trim().toLocaleLowerCase();
  if (!needle || haystack.includes(needle)) return true;
  let index = 0;
  for (const char of haystack) if (char === needle[index]) index += 1;
  return index === needle.length;
}

class TypeManagerModal extends Modal {
  private query = "";
  private listEl!: HTMLElement;
  private inputEl!: HTMLInputElement;

  constructor(
    app: App,
    private entries: TypeManagerEntry[],
    private suggestions: string[],
    private add: (value: string) => Promise<string>,
    private rename: (previous: string, value: string) => Promise<string>,
    private remove: (value: string) => Promise<void>,
  ) { super(app); }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.addClass("pdf-pager-type-manager");
    this.contentEl.createEl("h3", { text: t("管理阅读类型") });
    const createRow = this.contentEl.createDiv("pdf-pager-type-create-row");
    this.inputEl = createRow.createEl("input", {
      type: "search",
      attr: { placeholder: t("搜索或输入新 type"), "aria-label": t("搜索或输入新 type"), maxlength: "40" },
    });
    const addButton = createRow.createEl("button", { cls: "mod-cta", text: t("新增") });
    this.listEl = this.contentEl.createDiv("pdf-pager-type-manager-list");
    this.inputEl.addEventListener("input", () => {
      this.query = this.inputEl.value;
      this.renderList();
    });
    const create = () => {
      const value = this.inputEl.value;
      addButton.disabled = true;
      void this.add(value).then((type) => {
        if (!this.entries.some((entry) => entry.value.toLocaleLowerCase() === type.toLocaleLowerCase())) {
          this.entries.push({ value: type, noteCount: 0 });
        }
        this.inputEl.value = "";
        this.query = "";
        this.renderList();
      }).catch((error) => new Notice(String(error instanceof Error ? error.message : error)))
        .finally(() => { addButton.disabled = false; });
    };
    addButton.addEventListener("click", create);
    this.inputEl.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      create();
    });
    this.renderList();
    window.setTimeout(() => this.inputEl.focus(), 0);
  }

  private renderList(): void {
    this.listEl.empty();
    const matches = this.entries
      .filter((entry) => fuzzyContains(`${typeLabel(entry.value)} ${entry.value}`, this.query))
      .sort((a, b) => typeLabel(a.value).localeCompare(typeLabel(b.value), uiLocale()));
    const existing = new Set(this.entries.map((entry) => entry.value.toLocaleLowerCase()));
    const suggestions = this.query.trim() ? this.suggestions
      .filter((value) => !existing.has(value.toLocaleLowerCase()))
      .filter((value) => fuzzyContains(value, this.query))
      .sort((a, b) => a.localeCompare(b, uiLocale()))
      .slice(0, 20) : [];
    if (matches.length === 0 && suggestions.length === 0) {
      this.listEl.createDiv({
        cls: "pdf-pager-log-empty",
        text: this.query.trim() ? t("没有匹配类型；可直接新增") : t("暂无已管理类型"),
      });
      return;
    }
    for (const entry of matches) {
      const row = this.listEl.createDiv("pdf-pager-type-manager-row");
      const label = row.createDiv("pdf-pager-type-manager-label");
      label.createSpan({ text: typeLabel(entry.value) });
      row.createSpan({ cls: "pdf-pager-type-manager-count", text: t("{0} 篇", entry.noteCount) });
      const edit = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("重命名 {0}", entry.value), title: t("重命名") } });
      setIcon(edit, "pencil");
      edit.addEventListener("click", () => {
        new TypeNameModal(this.app, t("重命名类型"), entry.value, t("会同步修改 {0} 篇已关联笔记。", entry.noteCount), async (value) => {
          const renamed = await this.rename(entry.value, value);
          entry.value = renamed;
          this.renderList();
        }).open();
      });
      const remove = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("删除 {0}", entry.value), title: t("删除") } });
      setIcon(remove, "trash-2");
      remove.addEventListener("click", () => {
        new TypeDeleteModal(this.app, entry.value, entry.noteCount, async () => {
          await this.remove(entry.value);
          this.entries = this.entries.filter((item) => item !== entry);
          this.renderList();
        }).open();
      });
    }
    for (const value of suggestions) {
      const row = this.listEl.createDiv("pdf-pager-type-manager-row is-suggestion");
      const label = row.createDiv("pdf-pager-type-manager-label");
      label.createSpan({ text: value });
      label.createSpan({ cls: "pdf-pager-type-manager-raw", text: t("Vault 中已有") });
      const use = row.createEl("button", { text: t("添加") });
      use.addEventListener("click", () => {
        use.disabled = true;
        void this.add(value).then((type) => {
          this.entries.push({ value: type, noteCount: 0 });
          this.renderList();
        }).catch((error) => new Notice(String(error instanceof Error ? error.message : error)))
          .finally(() => { use.disabled = false; });
      });
    }
  }
}

export class ReadingLogView extends ItemView {
  private revision = 0;
  private lastSignature = "";
  private loaded = false;
  private openSections = new Map<string, boolean>();
  private sectionStorageKey: string;
  private typeStorageKey: string;
  private selectedType: string;
  private availableTypes: string[] = [];
  private vaultTypes: string[] = [];
  private typeNotes = new Map<string, TFile[]>();

  constructor(leaf: WorkspaceLeaf, private host: ReadingLogHost) {
    super(leaf);
    this.sectionStorageKey = `pdf-pager-hz:log-sections:${host.app.vault.getName()}`;
    this.typeStorageKey = `pdf-pager-hz:log-type:${host.app.vault.getName()}`;
    const storedType: unknown = host.app.loadLocalStorage(this.typeStorageKey);
    this.selectedType = typeof storedType === "string" ? storedType : "*";
    const stored: unknown = host.app.loadLocalStorage(this.sectionStorageKey);
    if (stored && typeof stored === "object") {
      for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
        if (typeof value === "boolean") this.openSections.set(key, value);
      }
    }
  }

  getViewType(): string { return READING_LOG_VIEW; }
  getDisplayText(): string { return t("阅读日志"); }
  getIcon(): string { return "bar-chart-3"; }

  async onOpen(): Promise<void> {
    this.addAction("refresh-cw", t("刷新阅读日志"), () => void this.refresh(true));
    this.registerInterval(window.setInterval(() => void this.refresh(), 30_000));
    this.registerEvent(this.app.metadataCache.on("changed", () => void this.refresh(true)));
    await this.refresh();
  }

  async refresh(force = false): Promise<void> {
    const revision = ++this.revision;
    const root = this.contentEl;
    const preferences = this.host.getReadingLogPreferences();
    root.addClass("pdf-pager-log-view");
    root.setCssProps({ "--pdf-pager-log-mobile-bottom-padding": `${preferences.mobileLogBottomPadding}px` });
    if (!this.loaded) {
      root.empty();
      root.createDiv({ cls: "pdf-pager-log-loading", text: t("正在汇总阅读记录…") });
    }
    const sessions = await this.host.store.readingSessions();
    const configuredTypes = this.host.getReadingTypes();
    this.vaultTypes = this.collectVaultTypes();
    const signature = `${preferences.sessionMergeMinutes}|${preferences.dayEndMinutes}|${preferences.mobileLogBottomPadding}|${configuredTypes.join("\u001f")}|` + sessions.map((session) => [
      session.id, session.pdfPath, session.day, session.updatedAt, session.durationMs,
      session.startPage, session.endPage,
    ].join(":")).join("|");
    if (!force && this.loaded && signature === this.lastSignature) return;
    const summaries = aggregateReadingSessions(sessions, preferences.sessionMergeMinutes);
    if (revision !== this.revision) return;
    this.lastSignature = signature;
    this.loaded = true;
    const todayKey = localDayKey(Date.now(), preferences.dayEndMinutes);
    const yesterdayKey = shiftDay(todayKey, -1);
    const resolved = await Promise.all(summaries.map(async (summary) => {
      const note = await this.host.resolveReadingNote(summary.pdfPath);
      if (!note) return { summary, note, status: "unlinked" as const, type: UNCLASSIFIED_READING_TYPE };
      const content = await this.app.vault.cachedRead(note);
      const frontmatter = this.app.metadataCache.getFileCache(note)?.frontmatter;
      return { summary, note, status: settlementStatus(content, summary), type: readingType(frontmatter?.type) };
    }));
    if (revision !== this.revision) return;
    const discoveredTypes = resolved.map((item) => item.type).filter((type) => type !== UNCLASSIFIED_READING_TYPE);
    const types = [...normalizeReadingTypes([...configuredTypes, ...discoveredTypes]), UNCLASSIFIED_READING_TYPE].sort((a, b) => {
      if (a === UNCLASSIFIED_READING_TYPE) return 1;
      if (b === UNCLASSIFIED_READING_TYPE) return -1;
      return a.localeCompare(b, uiLocale());
    });
    const canonicalTypes = new Map(types.map((type) => [type.toLocaleLowerCase(), type]));
    for (const item of resolved) {
      if (item.type !== UNCLASSIFIED_READING_TYPE) item.type = canonicalTypes.get(item.type.toLocaleLowerCase()) ?? item.type;
    }
    this.availableTypes = types.filter((type) => type !== UNCLASSIFIED_READING_TYPE);
    this.typeNotes = this.collectTypeNotes(resolved);
    if (this.selectedType !== "*" && !types.includes(this.selectedType)) this.selectedType = "*";
    const visible = this.selectedType === "*" ? resolved : resolved.filter((item) => item.type === this.selectedType);
    root.empty();
    const heading = root.createDiv("pdf-pager-log-heading");
    const title = heading.createDiv();
    title.createEl("h2", { text: t("阅读日志") });
    title.createDiv({ cls: "pdf-pager-log-subtitle", text: t("阅读时自动记录，写日记时手动结算。") });
    this.renderTypeTabs(root, types);
    const todayItems = visible.filter((item) => item.summary.day === todayKey);
    const todaySettled = todayItems.length > 0 && todayItems.every((item) => item.status === "settled");
    const settle = heading.createEl("button", {
      cls: todaySettled ? undefined : "mod-cta",
      text: todaySettled ? t("今日已结算") : todayItems.some((item) => item.status === "outdated") ? t("更新今日结算") : t("结算今天"),
    });
    settle.disabled = todayItems.length === 0 || todaySettled;
    settle.addEventListener("click", () => void this.settle(todayKey, todayItems));

    this.renderDay(root, "today", t("今天"), todayKey, visible, true, true);
    this.renderDay(root, "yesterday", t("昨天"), yesterdayKey, visible, false, true);
    this.renderHistory(root, yesterdayKey, visible);
    this.renderWeek(root, todayKey, visible);
    this.renderMonth(root, todayKey, visible);
  }

  private renderTypeTabs(root: HTMLElement, types: string[]): void {
    const bar = root.createDiv("pdf-pager-log-type-bar");
    const tabs = bar.createDiv({
      cls: "pdf-pager-log-type-tabs",
      attr: { role: "tablist", "aria-label": t("按笔记 type 筛选阅读统计") },
    });
    for (const type of ["*", ...types]) {
      const active = type === this.selectedType;
      const button = tabs.createEl("button", {
        cls: active ? "pdf-pager-log-type-tab is-active" : "pdf-pager-log-type-tab",
        text: type === "*" ? t("全部") : typeLabel(type),
        attr: {
          role: "tab",
          "aria-selected": String(active),
          title: type === "*" ? t("显示全部类型") : `type: ${type === UNCLASSIFIED_READING_TYPE ? t("未设置") : type}`,
        },
      });
      button.addEventListener("click", () => {
        if (type === this.selectedType) return;
        this.selectedType = type;
        this.host.app.saveLocalStorage(this.typeStorageKey, type);
        void this.refresh(true);
      });
    }
    const manage = bar.createEl("button", {
      cls: "pdf-pager-log-type-manage clickable-icon",
      attr: { "aria-label": t("新增和管理阅读类型"), title: t("新增和管理类型") },
    });
    setIcon(manage, "plus");
    manage.addEventListener("click", () => this.manageTypes());
  }

  private renderDay(
    root: HTMLElement, key: string, label: string, day: string, items: ResolvedSummary[], open: boolean, allowSettle: boolean,
  ): void {
    const section = root.createEl("details", { cls: "pdf-pager-log-section" });
    section.open = this.openSections.get(key) ?? open;
    section.addEventListener("toggle", () => this.rememberSection(key, section.open));
    const summaryEl = section.createEl("summary");
    const dayItems = items.filter((item) => item.summary.day === day);
    summaryEl.createSpan({ text: label });
    summaryEl.createSpan({ cls: "pdf-pager-log-section-total", text: formatDuration(dayItems.reduce((sum, item) => sum + item.summary.durationMs, 0)) });
    const body = section.createDiv("pdf-pager-log-section-body");
    const allSettled = dayItems.length > 0 && dayItems.every((item) => item.status === "settled");
    if (allSettled) summaryEl.createSpan({ cls: "pdf-pager-log-settlement is-settled", text: t("已结算") });
    if (allowSettle && dayItems.length > 0 && key !== "today" && !allSettled) {
      const actions = body.createDiv("pdf-pager-log-day-actions");
      const settle = actions.createEl("button", {
        text: dayItems.some((item) => item.status === "outdated") ? t("更新{0}结算", label) : t("结算{0}", label),
      });
      settle.addEventListener("click", () => void this.settle(day, dayItems));
    }
    if (dayItems.length === 0) {
      body.createDiv({ cls: "pdf-pager-log-empty", text: t("没有阅读记录") });
      return;
    }
    const grid = body.createDiv("pdf-pager-log-grid");
    for (const item of dayItems) this.renderBook(grid, item);
  }

  private renderBook(parent: HTMLElement, item: ResolvedSummary): void {
    const { summary, note } = item;
    const card = parent.createDiv("pdf-pager-log-book");
    card.setCssProps({ "--pdf-pager-book-hue": String(bookHue(summary.pdfPath)) });
    const heading = card.createDiv("pdf-pager-log-book-heading");
    const identity = heading.createDiv("pdf-pager-log-book-identity");
    identity.createSpan("pdf-pager-log-book-dot");
    const title = identity.createEl("button", {
      cls: "pdf-pager-log-book-title",
      text: fileName(summary.pdfPath),
      attr: { title: t("打开 {0}", summary.pdfPath) },
    });
    title.addEventListener("click", () => void this.host.openPdf(summary.pdfPath));
    const metrics = heading.createDiv("pdf-pager-log-book-metrics");
    metrics.createSpan({ cls: "pdf-pager-log-book-duration", text: formatDuration(summary.durationMs) });
    metrics.createSpan({ cls: "pdf-pager-log-book-pages", text: readingRange(summary) });

    const typeButton = card.createEl("button", {
      cls: item.type === UNCLASSIFIED_READING_TYPE ? "pdf-pager-log-book-type is-unclassified" : "pdf-pager-log-book-type",
      text: typeLabel(item.type),
      attr: { title: note ? t("选择 {0} 的 type", note.basename) : t("请先关联笔记") },
    });
    typeButton.addEventListener("click", () => {
      if (!note) { new Notice(t("请先为这个 PDF 关联笔记")); return; }
      this.chooseType(note, item.type);
    });

    const noteRow = card.createDiv("pdf-pager-log-note-row");
    noteRow.createSpan({ cls: "pdf-pager-log-note-label", text: t("日志：") });
    const noteButton = noteRow.createEl("button", {
      cls: note ? "pdf-pager-log-note" : "pdf-pager-log-note is-unlinked",
      text: note?.basename ?? t("选择关联笔记"),
      attr: { title: note ? t("打开 {0} 的 {1} 日志", note.path, summary.day) : t("结算前需要选择书籍笔记") },
    });
    noteButton.addEventListener("click", () => {
      if (note) void this.host.openReadingNote(note, summary.day, summary.pdfPath);
      else this.chooseNote(summary.pdfPath);
    });
    noteRow.createSpan({
      cls: `pdf-pager-log-settlement is-${item.status}`,
      text: statusLabel(item.status),
    });

    const detail = card.createEl("details", { cls: "pdf-pager-log-sessions" });
    detail.createEl("summary", { text: t("{0} 段记录", summary.sessions.length) });
    for (const session of summary.sessions) {
      const row = detail.createDiv("pdf-pager-log-session-row");
      row.createSpan({ text: `${clock(session.startedAt)}–${clock(session.endedAt)}` });
      row.createSpan({ text: formatDuration(session.durationMs) });
      row.createSpan({ text: summary.pdfPath.toLowerCase().endsWith(".epub")
        ? epubRange(session.startLocation, session.endLocation) : `p${session.startPage}–${session.endPage}` });
    }
  }

  private renderHistory(root: HTMLElement, yesterday: string, items: ResolvedSummary[]): void {
    const days = [...new Set(items.map((item) => item.summary.day).filter((day) => day < yesterday))].sort().reverse();
    if (days.length === 0) return;
    const section = root.createEl("details", { cls: "pdf-pager-log-section pdf-pager-log-history" });
    section.open = this.openSections.get("history") ?? false;
    section.addEventListener("toggle", () => this.rememberSection("history", section.open));
    const summary = section.createEl("summary");
    summary.createSpan({ text: t("更早") });
    summary.createSpan({ cls: "pdf-pager-log-section-total", text: t("{0} 个阅读日", days.length) });
    const body = section.createDiv("pdf-pager-log-section-body pdf-pager-log-history-list");
    for (const day of days) {
      const dayItems = items.filter((item) => item.summary.day === day);
      const total = dayItems.reduce((sum, item) => sum + item.summary.durationMs, 0);
      const allSettled = dayItems.every((item) => item.status === "settled");
      const group = body.createEl("details", { cls: "pdf-pager-log-history-day" });
      const groupSummary = group.createEl("summary");
      groupSummary.createSpan({ text: dayLabel(day) });
      if (allSettled) groupSummary.createSpan({ cls: "pdf-pager-log-settlement is-settled", text: t("已结算") });
      groupSummary.createSpan({ cls: "pdf-pager-log-section-total", text: formatDuration(total) });
      const content = group.createDiv("pdf-pager-log-history-day-body");
      if (!allSettled) {
        const actions = content.createDiv("pdf-pager-log-day-actions");
        const settle = actions.createEl("button", {
          text: dayItems.some((item) => item.status === "outdated") ? t("更新这一天") : t("结算这一天"),
        });
        settle.addEventListener("click", () => void this.settle(day, dayItems));
      }
      const grid = content.createDiv("pdf-pager-log-grid");
      for (const item of dayItems) this.renderBook(grid, item);
    }
  }

  private renderWeek(root: HTMLElement, today: string, items: ResolvedSummary[]): void {
    const days = weekDays(today);
    const totals = days.map((day) => items
      .filter((item) => item.summary.day === day)
      .reduce((sum, item) => sum + item.summary.durationMs, 0));
    const section = root.createEl("details", { cls: "pdf-pager-log-section pdf-pager-log-week" });
    section.open = this.openSections.get("week") ?? true;
    section.addEventListener("toggle", () => this.rememberSection("week", section.open));
    const summary = section.createEl("summary");
    summary.createSpan({ text: t("本周") });
    summary.createSpan({ cls: "pdf-pager-log-section-total", text: formatDuration(totals.reduce((sum, value) => sum + value, 0)) });
    const body = section.createDiv("pdf-pager-log-section-body");
    const labels = days.map((day) => new Intl.DateTimeFormat(uiLocale(), { weekday: "short" }).format(new Date(`${day}T12:00:00`)));
    const elapsed = Math.max(1, days.filter((day) => day <= today).length);
    this.renderChart(body, days, totals, labels, today, items, elapsed, false);
  }

  private renderMonth(root: HTMLElement, today: string, items: ResolvedSummary[]): void {
    const days = monthDays(today);
    const totals = days.map((day) => items
      .filter((item) => item.summary.day === day)
      .reduce((sum, item) => sum + item.summary.durationMs, 0));
    const section = root.createEl("details", { cls: "pdf-pager-log-section pdf-pager-log-month" });
    section.open = this.openSections.get("month") ?? false;
    section.addEventListener("toggle", () => this.rememberSection("month", section.open));
    const summary = section.createEl("summary");
    summary.createSpan({ text: t("本月") });
    const readingDays = totals.filter((value) => value > 0).length;
    summary.createSpan({ cls: "pdf-pager-log-section-total", text: t("{0} · 阅读 {1} 天", formatDuration(totals.reduce((sum, value) => sum + value, 0)), readingDays) });
    const body = section.createDiv("pdf-pager-log-section-body");
    this.renderChart(body, days, totals, days.map((day) => String(Number(day.slice(-2)))), today, items, days.length, true);
  }

  private renderChart(
    body: HTMLElement, days: string[], totals: number[], labels: string[], today: string,
    items: ResolvedSummary[], averageDivisor: number, scrollable: boolean,
  ): void {
    const wrapper = scrollable ? body.createDiv("pdf-pager-log-chart-scroll") : body;
    const chart = wrapper.createDiv(scrollable ? "pdf-pager-log-chart is-month" : "pdf-pager-log-chart");
    chart.setCssProps({
      "--pdf-pager-chart-days": String(days.length),
      "--pdf-pager-chart-min-width": `${days.length * 42}px`,
    });
    const total = totals.reduce((sum, value) => sum + value, 0);
    const average = total / Math.max(1, averageDivisor);
    const max = Math.max(...totals, average, 1);
    for (let index = 0; index < days.length; index += 1) {
      const column = chart.createDiv("pdf-pager-log-chart-column");
      const value = column.createDiv({ cls: "pdf-pager-log-chart-value", text: totals[index] ? formatDuration(totals[index]) : "" });
      value.setAttribute("aria-label", `${days[index]} ${formatDuration(totals[index])}`);
      const track = column.createDiv("pdf-pager-log-chart-track");
      const stack = track.createDiv("pdf-pager-log-chart-stack");
      const dayItems = items.filter((item) => item.summary.day === days[index]);
      for (const item of dayItems) {
        const bar = stack.createDiv("pdf-pager-log-chart-bar");
        bar.setCssProps({
          "--pdf-pager-bar-height": `${Math.max(4, item.summary.durationMs / max * 100)}%`,
          "--pdf-pager-book-hue": String(bookHue(item.summary.pdfPath)),
        });
        bar.setAttribute("title", `${fileName(item.summary.pdfPath)} · ${formatDuration(item.summary.durationMs)}`);
      }
      column.createDiv({ cls: days[index] === today ? "pdf-pager-log-chart-label is-today" : "pdf-pager-log-chart-label", text: labels[index] });
    }
    const averageLine = chart.createDiv("pdf-pager-log-chart-average");
    averageLine.setCssProps({ "--pdf-pager-average-bottom": `${24 + average / max * 112}px` });
    averageLine.createSpan({ text: t("日均 {0}", formatDuration(average)) });
    const books = new Map<string, string>();
    for (const item of items) {
      if (days.includes(item.summary.day)) books.set(item.summary.pdfPath, fileName(item.summary.pdfPath));
    }
    if (books.size > 0) {
      const legend = body.createDiv("pdf-pager-log-legend");
      for (const [path, name] of books) {
        const entry = legend.createDiv("pdf-pager-log-legend-item");
        entry.setCssProps({ "--pdf-pager-book-hue": String(bookHue(path)) });
        entry.createSpan("pdf-pager-log-book-dot");
        entry.createSpan({ text: name, attr: { title: path } });
      }
    }
  }

  private chooseNote(pdfPath: string): void {
    new NoteSuggestModal(this.app, pdfPath, (note) => {
      void this.host.linkReadingNote(pdfPath, note).then(() => this.refresh(true));
    }).open();
  }

  private chooseType(note: TFile, current: string): void {
    new TypeSuggestModal(this.app, normalizeReadingTypes([...this.availableTypes, ...this.vaultTypes]), current, (choice) => {
      if (choice.kind === "type") {
        void this.host.setReadingNoteType(note, choice.value).then(() => this.refresh(true));
      } else if (choice.kind === "clear") {
        void this.host.setReadingNoteType(note, null).then(() => this.refresh(true));
      } else {
        new TypeNameModal(this.app, t("新增并选择类型"), "", t("新类型会加入顶部筛选，并写入当前笔记的 type 属性。"), async (value) => {
          const type = await this.host.addReadingType(value);
          await this.host.setReadingNoteType(note, type);
          await this.refresh(true);
        }).open();
      }
    }).open();
  }

  private collectTypeNotes(items: ResolvedSummary[]): Map<string, TFile[]> {
    const grouped = new Map<string, Map<string, TFile>>();
    for (const item of items) {
      if (!item.note || item.type === UNCLASSIFIED_READING_TYPE) continue;
      const notes = grouped.get(item.type) ?? new Map<string, TFile>();
      notes.set(item.note.path, item.note);
      grouped.set(item.type, notes);
    }
    return new Map([...grouped].map(([type, notes]) => [type, [...notes.values()]]));
  }

  private collectVaultTypes(): string[] {
    const values: string[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
      values.push(...readingTypeValues(frontmatter?.type));
    }
    return normalizeReadingTypes(values);
  }

  private manageTypes(): void {
    const entries = this.availableTypes.map((value) => ({ value, noteCount: this.typeNotes.get(value)?.length ?? 0 }));
    new TypeManagerModal(
      this.app,
      entries,
      this.vaultTypes,
      async (value) => {
        const type = await this.host.addReadingType(value);
        await this.refresh(true);
        return type;
      },
      async (previous, value) => {
        const normalized = normalizeReadingTypeName(value);
        const duplicate = this.availableTypes.find((type) => (
          type.toLocaleLowerCase() === normalized.toLocaleLowerCase()
          && type.toLocaleLowerCase() !== previous.toLocaleLowerCase()
        ));
        if (duplicate) throw new Error(t("已经存在类型“{0}”", duplicate));
        const notes = this.typeNotes.get(previous) ?? [];
        const next = await this.host.renameReadingType(previous, value, notes);
        if (this.selectedType === previous) {
          this.selectedType = next;
          this.host.app.saveLocalStorage(this.typeStorageKey, next);
        }
        await this.refresh(true);
        return next;
      },
      async (value) => {
        const notes = this.typeNotes.get(value) ?? [];
        if (this.selectedType === value) {
          this.selectedType = "*";
          this.host.app.saveLocalStorage(this.typeStorageKey, "*");
        }
        await this.host.deleteReadingType(value, notes);
        await this.refresh(true);
      },
    ).open();
  }

  private rememberSection(key: string, open: boolean): void {
    this.openSections.set(key, open);
    this.host.app.saveLocalStorage(this.sectionStorageKey, Object.fromEntries(this.openSections));
  }

  private async settle(day: string, items: ResolvedSummary[]): Promise<void> {
    const result = await this.host.settleReadingDay(day, items.map((item) => item.summary.pdfPath));
    if (result.settled.length === 0 && result.unresolved.length > 0) {
      new Notice(t("请先为当天的 PDF 关联书籍笔记"));
    } else if (result.unresolved.length > 0) {
      new Notice(t("已结算 {0} 本；还有 {1} 本未关联笔记", result.settled.length, result.unresolved.length));
    } else {
      new Notice(t("已结算 {0} 本书；之后有新记录时可再次结算更新", result.settled.length));
    }
    await this.refresh(true);
    if (result.settled.length === 1 && result.unresolved.length === 0) await this.host.openReadingNote(result.settled[0]);
  }
}
