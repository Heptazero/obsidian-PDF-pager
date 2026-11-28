import { t } from "./i18n.ts";
import { Component, Modal, Platform, setIcon, type App, type FileView } from "obsidian";
import { bindReaderDrag, createPanelHeader, setFocusButton, watchReaderToolbar } from "./reader-controls";
import type { Bookmark, ReadingState } from "./reading-state";

export interface PagerActions {
  previous(): void;
  next(): void;
  goTo(page: number): void;
  addBookmark(): void;
  deleteBookmark(bookmark: Bookmark): void;
  fit(mode: "page-fit" | "page-width"): void;
  width(factor: number): void;
  openReadingNote(): void;
  openReadingLog(): void;
  toggleFocusMode(): void;
}

function button(parent: HTMLElement, icon: string, label: string, callback: () => void): HTMLButtonElement {
  const element = parent.createEl("button", { cls: "pdf-pager-button", attr: { "aria-label": label, title: label, type: "button" } });
  setIcon(element, icon);
  element.addEventListener("click", (event) => { event.stopPropagation(); callback(); });
  return element;
}

class DeleteBookmarkModal extends Modal {
  constructor(app: App, bookmark: Bookmark, onDelete: () => void) {
    super(app);
    this.setTitle(t("删除书签"));
    this.contentEl.createEl("p", { text: t("删除“{0}”？PDF 文件不会改变。", bookmark.label) });
    const actions = this.contentEl.createDiv("pdf-pager-confirm-actions");
    const cancel = actions.createEl("button", { text: t("取消") });
    cancel.addEventListener("click", () => this.close());
    const remove = actions.createEl("button", { cls: "mod-warning", text: t("删除书签") });
    remove.addEventListener("click", () => { this.close(); onDelete(); });
  }
}

export class PagerUi {
  private lifetime = new Component();
  private viewport: HTMLDivElement;
  private details: HTMLDivElement;
  private panel: HTMLDivElement;
  private resetRailPlacement: () => void;
  private resetPanelPlacement: () => void;
  private panelFocus: HTMLButtonElement;
  private pageInput: HTMLInputElement;
  private total: HTMLSpanElement;
  private progress: HTMLSpanElement;
  private prev: HTMLButtonElement;
  private next: HTMLButtonElement;
  private bookmark: HTMLButtonElement;
  private listButton: HTMLButtonElement;
  private rail: HTMLDivElement;
  private railPrev: HTMLButtonElement;
  private railStatus: HTMLButtonElement;
  private railNext: HTMLButtonElement;
  private headerAction: HTMLElement;
  private noteAction: HTMLElement;
  private focusAction: HTMLElement;
  private focusExit: HTMLButtonElement;
  private state: ReadingState = { bookmarks: [] };
  private page = 1;
  private pageCount = 1;
  private path = "";
  private panelMode: "bookmarks" | "width" | null = null;
  private factor = 1;
  private sliceIndex = 0;
  private sliceCount = 1;
  private widthSlider: HTMLInputElement | null = null;
  private widthLabel: HTMLSpanElement | null = null;

  constructor(private app: App, private view: FileView, private actions: PagerActions) {
    view.containerEl.addClass("pdf-pager-host");
    this.lifetime.load();
    const viewport = this.viewport = view.containerEl.createDiv("pager-reader-viewport");
    if (Platform.isMobile) watchReaderToolbar(this.lifetime, view.containerEl, app.workspace);
    this.rail = viewport.createDiv("pager-reader-rail");
    this.railPrev = button(this.rail, "chevron-left", t("上一屏"), () => actions.previous());
    this.railStatus = this.rail.createEl("button", {
      cls: "pager-reader-status", text: "1/1",
      attr: { type: "button", "aria-expanded": "false", "aria-description": t("长按拖动翻页控件") },
    });
    this.railStatus.addEventListener("click", () => this.toggleBar());
    this.railNext = button(this.rail, "chevron-right", t("下一屏"), () => actions.next());
    this.resetRailPlacement = bindReaderDrag(this.lifetime, viewport, this.rail, this.rail, true);

    this.panel = viewport.createDiv("pager-reader-panel");
    this.panel.hidden = true;
    const handle = createPanelHeader(this.panel, t("PDF 阅读设置"), () => this.toggleBar());
    this.resetPanelPlacement = bindReaderDrag(this.lifetime, viewport, this.panel, handle);
    for (const event of ["pointerdown", "keydown", "click"] as const) {
      this.lifetime.registerDomEvent(this.panel, event, (event) => event.stopPropagation());
    }
    for (const event of ["touchstart", "touchmove"] as const) {
      this.lifetime.registerDomEvent(this.panel, event, (event) => event.stopPropagation(), { passive: true });
    }
    const toolbar = this.panel.createDiv("pager-reader-actions");
    this.bookmark = button(toolbar, "bookmark-plus", t("给当前页加书签"), () => actions.addBookmark());
    this.listButton = button(toolbar, "book-marked", t("书签列表"), () => this.togglePanel("bookmarks"));
    button(toolbar, "expand", t("调整页面宽度"), () => this.togglePanel("width"));
    button(toolbar, "file-text", t("打开书籍日志"), () => actions.openReadingNote());
    button(toolbar, "bar-chart-3", t("阅读日志"), () => actions.openReadingLog());
    this.panelFocus = button(toolbar, "maximize-2", t("进入专注模式"), () => actions.toggleFocusMode());
    setFocusButton(this.panelFocus, false);
    const readout = this.panel.createDiv("pdf-pager-readout");
    this.prev = button(readout, "chevron-left", t("上一页"), () => actions.previous());
    this.pageInput = readout.createEl("input", { type: "number", attr: { min: "1", inputmode: "numeric", "aria-label": t("PDF 页码") } });
    this.pageInput.addEventListener("change", () => actions.goTo(Number(this.pageInput.value)));
    this.total = readout.createSpan({ text: "/1" });
    this.progress = readout.createSpan({ cls: "pdf-pager-progress", text: "0%" });
    this.next = button(readout, "chevron-right", t("下一页"), () => actions.next());
    this.details = this.panel.createDiv("pdf-pager-details");
    this.details.hidden = true;
    this.headerAction = view.addAction("book-open", t("显示或隐藏 PDF 翻页控制"), () => this.toggleBar());
    this.noteAction = view.addAction("file-text", t("打开关联书籍日志"), () => this.actions.openReadingNote());
    this.focusAction = view.addAction("maximize-2", t("进入 PDF 专注模式"), () => this.actions.toggleFocusMode());
    this.focusExit = button(view.containerEl, "minimize-2", t("退出 PDF 专注模式"), () => this.actions.toggleFocusMode());
    this.focusExit.addClass("pdf-pager-focus-exit");
    this.render();
  }

  setFocusMode(enabled: boolean, active: boolean): void {
    const label = enabled ? t("退出 PDF 专注模式") : t("进入 PDF 专注模式");
    setIcon(this.focusAction, enabled ? "minimize-2" : "maximize-2");
    this.focusAction.setAttribute("aria-label", label);
    this.focusAction.setAttribute("aria-pressed", String(enabled));
    this.focusAction.setAttribute("title", label);
    this.focusAction.setAttribute("data-tooltip-position", "bottom");
    setFocusButton(this.panelFocus, enabled);
    this.focusAction.toggleClass("is-active", enabled);
    this.view.containerEl.toggleClass("pdf-pager-focus-active", active);
  }

  setFile(path: string, state: ReadingState, pageCount: number): void {
    this.path = path;
    this.state = state;
    this.pageCount = Math.max(1, pageCount);
    this.sliceIndex = 0;
    this.sliceCount = 1;
    this.panelMode = null;
    this.panel.hidden = true;
    this.details.hidden = true;
    this.railStatus.setAttribute("aria-expanded", "false");
    this.resetPanelPlacement();
    this.resetRailPlacement();
    this.render();
  }

  update(page: number, pageCount: number, state: ReadingState): void {
    this.page = page;
    this.pageCount = Math.max(1, pageCount);
    this.state = state;
    this.render();
  }

  setFactor(factor: number): void {
    this.factor = factor;
    if (this.widthSlider) this.widthSlider.value = String(Math.round(factor * 100));
    if (this.widthLabel) this.widthLabel.textContent = `${Math.round(factor * 100)}%`;
  }

  setSlice(index: number, count: number): void {
    this.sliceCount = Math.max(1, count);
    this.sliceIndex = Math.max(0, Math.min(this.sliceCount - 1, index));
    this.render();
  }

  toggleBar(): void {
    this.panel.hidden = !this.panel.hidden;
    this.railStatus.setAttribute("aria-expanded", String(!this.panel.hidden));
  }

  private togglePanel(mode: "bookmarks" | "width"): void {
    this.panelMode = this.panelMode === mode ? null : mode;
    this.details.hidden = this.panelMode === null;
    this.renderPanel();
  }

  private render(): void {
    this.pageInput.value = String(this.page);
    this.pageInput.max = String(this.pageCount);
    this.total.textContent = `/${this.pageCount}`;
    const percent = Math.round((this.page / this.pageCount) * 100);
    this.progress.textContent = this.sliceCount > 1
      ? t("{0}% · {1}/{2} 屏", percent, this.sliceIndex + 1, this.sliceCount)
      : `${percent}%`;
    this.prev.disabled = this.page <= 1 && this.sliceIndex === 0;
    this.next.disabled = this.page >= this.pageCount && this.sliceIndex >= this.sliceCount - 1;
    this.prev.setAttribute("aria-label", this.sliceCount > 1 ? t("上一屏") : t("上一页"));
    this.next.setAttribute("aria-label", this.sliceCount > 1 ? t("下一屏") : t("下一页"));
    const already = this.state.bookmarks.some((item) => item.page === this.page);
    this.bookmark.disabled = already;
    this.bookmark.setAttribute("aria-label", already ? t("当前页已有书签") : t("给当前页加书签"));
    this.listButton.setAttribute("aria-label", t("书签列表，{0} 个", this.state.bookmarks.length));
    const status = this.sliceCount > 1
      ? `${this.sliceIndex + 1}/${this.sliceCount}`
      : `${this.page}/${this.pageCount}`;
    this.railStatus.textContent = status;
    this.railStatus.setAttribute("aria-label", this.sliceCount > 1
      ? t("当前第 {0}/{1} 屏，点击展开完整控制", this.sliceIndex + 1, this.sliceCount)
      : t("当前第 {0}/{1} 页，点击展开完整控制", this.page, this.pageCount));
    this.railPrev.disabled = this.prev.disabled;
    this.railNext.disabled = this.next.disabled;
    this.railPrev.setAttribute("aria-label", this.prev.getAttribute("aria-label") ?? t("上一屏"));
    this.railNext.setAttribute("aria-label", this.next.getAttribute("aria-label") ?? t("下一屏"));
    if (this.panelMode === "bookmarks") this.renderPanel();
  }

  private renderPanel(): void {
    this.details.empty();
    this.widthSlider = null;
    this.widthLabel = null;
    if (this.panelMode === "bookmarks") {
      const heading = this.details.createDiv("pdf-pager-panel-heading");
      heading.createSpan({ text: t("书签") });
      button(heading, "bookmark-plus", t("给当前页加书签"), () => this.actions.addBookmark());
      if (this.state.bookmarks.length === 0) {
        this.details.createDiv({ cls: "pdf-pager-empty", text: t("还没有书签") });
      }
      for (const item of this.state.bookmarks) {
        const row = this.details.createDiv("pdf-pager-bookmark-row");
        const jump = row.createEl("button", { cls: "pdf-pager-bookmark-jump", text: item.label });
        jump.addEventListener("click", () => { this.actions.goTo(item.page); this.togglePanel("bookmarks"); });
        button(row, "trash-2", t("删除{0}", item.label), () => {
          new DeleteBookmarkModal(this.app, item, () => this.actions.deleteBookmark(item)).open();
        });
      }
      return;
    }
    if (this.panelMode === "width") {
      this.details.createDiv({ cls: "pdf-pager-panel-heading", text: t("最小页面宽度") });
      const row = this.details.createDiv("pdf-pager-width-row");
      row.createSpan({ text: t("窄") });
      const slider = row.createEl("input", { type: "range", attr: { min: "70", max: "160", step: "5", value: String(Math.round(this.factor * 100)), "aria-label": t("PDF 最小显示宽度") } });
      const value = row.createSpan({ text: `${Math.round(this.factor * 100)}%` });
      this.widthSlider = slider;
      this.widthLabel = value;
      row.addEventListener("pointerdown", (event) => event.stopPropagation());
      row.addEventListener("pointermove", (event) => event.stopPropagation());
      row.addEventListener("touchstart", (event) => event.stopPropagation(), { passive: true });
      row.addEventListener("touchmove", (event) => event.stopPropagation(), { passive: true });
      slider.addEventListener("pointermove", (event) => event.stopPropagation());
      slider.addEventListener("input", () => { value.textContent = `${slider.value}%`; this.actions.width(Number(slider.value) / 100); });
      row.createSpan({ text: t("宽") });
      const fits = this.details.createDiv("pdf-pager-fit-buttons");
      const whole = fits.createEl("button", { text: t("适合整页") });
      whole.addEventListener("click", () => this.actions.fit("page-fit"));
      const wide = fits.createEl("button", { text: t("适合宽度") });
      wide.addEventListener("click", () => this.actions.fit("page-width"));
      this.details.createDiv({ cls: "pdf-pager-hint", text: t("以当前适配方式为 100%。可双指放大，缩小到此宽度为止；不修改 PDF。") });
    }
  }

  destroy(): void {
    this.lifetime.unload();
    this.headerAction.remove();
    this.noteAction.remove();
    this.focusAction.remove();
    this.focusExit.remove();
    this.viewport.remove();
    this.view.containerEl.removeClass("pdf-pager-host");
  }
}
