import { Modal, Notice, setIcon, type App } from "obsidian";
import { t, uiLocale } from "./i18n.ts";
import type { Bookmark } from "./reading-state";

export function showBookmarkState(button: HTMLButtonElement, saved: boolean, addLabel: string): void {
  const label = saved ? t("取消当前书签") : addLabel;
  setIcon(button, saved ? "bookmark-check" : "bookmark-plus");
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(saved));
}

export class BookmarkList extends Modal {
  constructor(
    app: App,
    private items: Bookmark[],
    private jump: (bookmark: Bookmark) => void,
    private remove: (bookmark: Bookmark) => Promise<Bookmark[]>,
  ) { super(app); }

  onOpen(): void {
    this.setTitle(t("书签列表"));
    this.render();
  }

  private render(): void {
    this.contentEl.empty();
    const list = this.contentEl.createDiv("epub-pager-toc-list");
    if (!this.items.length) list.createDiv({ cls: "pdf-pager-empty", text: t("还没有书签") });
    const format = new Intl.DateTimeFormat(uiLocale(), { year: "numeric", month: "short", day: "numeric" });
    for (const item of this.items) {
      const row = list.createDiv("pdf-pager-bookmark-row");
      const label = item.epub ? item.label : t("第 {0} 页", item.page);
      const jump = row.createEl("button", { cls: "epub-pager-toc-row", attr: { type: "button" } });
      jump.createSpan({ text: label });
      const date = item.createdAt ?? item.updatedAt;
      if (Number.isFinite(date) && Math.abs(date) <= 8.64e15) {
        jump.createEl("time", { cls: "epub-pager-toc-percent", text: format.format(date), attr: { datetime: new Date(date).toISOString() } });
      }
      jump.addEventListener("click", () => { this.close(); this.jump(item); });
      const remove = row.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": t("删除{0}", label), title: t("删除{0}", label) } });
      setIcon(remove, "trash-2");
      remove.addEventListener("click", () => {
        const confirm = new Modal(this.app);
        confirm.setTitle(t("删除书签"));
        confirm.contentEl.createEl("p", { text: t("要删除书签“{0}”吗？", label) });
        const actions = confirm.contentEl.createDiv("pdf-pager-confirm-actions");
        actions.createEl("button", { text: t("取消") }).onclick = () => confirm.close();
        actions.createEl("button", { cls: "mod-warning", text: t("删除书签") }).onclick = () => {
          confirm.close();
          remove.disabled = true;
          void this.remove(item).then((items) => {
            this.items = items;
            this.render();
          }).catch((err) => {
            remove.disabled = false;
            new Notice(t("书签删除失败：{0}", String(err)));
          });
        };
        confirm.open();
      });
    }
    const footer = this.contentEl.createDiv("pdf-pager-confirm-actions");
    footer.createEl("button", { text: t("关闭书签列表"), attr: { type: "button" } }).onclick = () => this.close();
  }
}
