import { Modal, setIcon, type App } from "obsidian";
import { EpubCFI, type Book, type Contents } from "epubjs";
import { t } from "./i18n.ts";

const IMAGE_SELECTOR = "img[src], svg image";
const ARCHIVE_ORIGIN = "https://epub.invalid";

function imageSource(element: Element): string {
  return element.localName === "img"
    ? (element as HTMLImageElement).currentSrc || element.getAttribute("src") || ""
    : element.getAttribute("href") || element.getAttributeNS("http://www.w3.org/1999/xlink", "href") || "";
}

function embeddedUrl(url: string): boolean {
  return url.startsWith("blob:") || /^data:image\/(?:png|gif|jpeg|webp|avif|svg\+xml|bmp)[;,]/i.test(url);
}

function imageLabel(element: Element, fallback: string): string {
  return element.getAttribute("alt")?.trim() || element.closest("figure")?.querySelector("figcaption")?.textContent?.trim() || fallback;
}

export function bindImagePreview(contents: Contents, preview: (url: string, label: string) => void): () => void {
  const click = (event: MouseEvent) => {
    const target = (event.target as Element | null)?.closest?.(IMAGE_SELECTOR);
    if (!target || target.closest("a[href]") || contents.document.getSelection()?.isCollapsed === false) return;
    const url = imageSource(target);
    if (!embeddedUrl(url)) return;
    event.preventDefault();
    preview(url, imageLabel(target, t("图片预览")));
  };
  contents.document.addEventListener("click", click);
  return () => contents.document.removeEventListener("click", click);
}

function archiveImage(book: Book, chapter: string, source: string): Promise<string> | string | null {
  if (embeddedUrl(source)) return source;
  if (!source || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(source)) return null;
  const base = new URL(chapter, ARCHIVE_ORIGIN);
  const url = new URL(source, base);
  if (base.origin !== ARCHIVE_ORIGIN || url.origin !== ARCHIVE_ORIGIN || !book.archived) return null;
  return book.archive.createUrl(url.pathname, { base64: false });
}

export class EpubImageIndex extends Modal {
  private closed = false;

  constructor(app: App, private book: Book, private jump: (cfi: string) => void) { super(app); }

  onOpen(): void {
    this.setTitle(t("全书图片"));
    const grid = this.contentEl.createDiv("epub-pager-images");
    const status = this.contentEl.createEl("p", { text: t("正在查找书内图片…"), attr: { role: "status" } });
    void this.scan(grid, status);
  }

  onClose(): void { this.closed = true; this.contentEl.empty(); }

  private async scan(grid: HTMLElement, status: HTMLElement): Promise<void> {
    let count = 0;
    let incomplete = false;
    // Read the archive directly. The live section documents stay owned by epub.js.
    for (let index = 0; !this.closed; index++) {
      const section = this.book.section(index);
      if (!section) break;
      try {
        const document = await this.book.load(section.url) as Document;
        if (this.closed) return;
        for (const element of Array.from(document.querySelectorAll(IMAGE_SELECTOR))) {
          if (this.closed) return;
          let url: string | null;
          try { url = await archiveImage(this.book, section.url, imageSource(element)); }
          catch { incomplete = true; continue; }
          if (this.closed) return;
          if (!url || !embeddedUrl(url)) continue;
          const cfi = new EpubCFI(element, section.cfiBase).toString();
          const label = imageLabel(element, t("图片 {0}", ++count));
          const tile = grid.createEl("button", { cls: "epub-pager-image-tile", attr: { type: "button", "aria-label": label } });
          tile.createEl("img", { attr: { src: url, alt: "", loading: "lazy", decoding: "async" } });
          tile.createSpan({ text: label });
          tile.addEventListener("click", () => { this.close(); this.jump(cfi); });
        }
      } catch { incomplete = true; }
      if (index % 12 === 11) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
    if (this.closed) return;
    if (incomplete) status.textContent = t("有些图片无法读取");
    else if (!count) status.textContent = t("这本书没有可单独浏览的图片");
    else status.remove();
  }
}

export class EpubImagePreview extends Modal {
  constructor(app: App, private source: string, private label: string) { super(app); }

  onOpen(): void {
    this.setTitle(this.label);
    this.contentEl.addClass("epub-pager-image-preview");
    const stage = this.contentEl.createDiv("epub-pager-image-stage");
    const image = stage.createEl("img", { attr: { src: this.source, alt: this.label, draggable: "false" } });
    const controls = this.contentEl.createDiv("epub-pager-image-controls");
    const pointers = new Map<number, { x: number; y: number }>();
    let scale = 1;
    let x = 0;
    let y = 0;
    const update = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      if (image.naturalWidth && image.naturalHeight) {
        const fit = Math.min(w / image.naturalWidth, h / image.naturalHeight);
        const limitX = Math.max(0, (image.naturalWidth * fit * scale - w) / 2);
        const limitY = Math.max(0, (image.naturalHeight * fit * scale - h) / 2);
        x = Math.max(-limitX, Math.min(limitX, x));
        y = Math.max(-limitY, Math.min(limitY, y));
      }
      if (scale === 1) x = y = 0;
      image.setCssProps({ "--epub-image-scale": String(scale), "--epub-image-x": `${x}px`, "--epub-image-y": `${y}px` });
      minus.disabled = scale <= 1;
      plus.disabled = scale >= 8;
      reset.textContent = `${Math.round(scale * 100)}%`;
    };
    const zoom = (value: number, pointX = 0, pointY = 0) => {
      const next = Math.max(1, Math.min(8, value));
      x = pointX + (x - pointX) * next / scale;
      y = pointY + (y - pointY) * next / scale;
      scale = next;
      update();
    };
    const button = (icon: string, label: string, action: () => void) => {
      const el = controls.createEl("button", { attr: { type: "button", "aria-label": label, title: label } });
      if (icon) setIcon(el, icon);
      el.addEventListener("click", action);
      return el;
    };
    const minus = button("minus", t("缩小图片"), () => zoom(scale / 1.5));
    const reset = button("", t("重置图片缩放"), () => zoom(1));
    const plus = button("plus", t("放大图片"), () => zoom(scale * 1.5));
    button("x", t("关闭图片预览"), () => this.close());
    update();
    image.addEventListener("load", update);
    stage.addEventListener("pointerdown", (event) => {
      if (pointers.size >= 2 || event.button !== 0) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener("pointermove", (event) => {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const point = { x: event.clientX, y: event.clientY };
      const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
      pointers.set(event.pointerId, point);
      if (!other) {
        x += point.x - previous.x;
        y += point.y - previous.y;
        update();
        return;
      }
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      if (before < 1) return;
      const rect = stage.getBoundingClientRect();
      const centerX = (previous.x + other.x - rect.width) / 2 - rect.left;
      const centerY = (previous.y + other.y - rect.height) / 2 - rect.top;
      zoom(scale * Math.hypot(point.x - other.x, point.y - other.y) / before, centerX, centerY);
      x += (point.x - previous.x) / 2;
      y += (point.y - previous.y) / 2;
      update();
    });
    const release = (event: PointerEvent) => { pointers.delete(event.pointerId); };
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) stage.addEventListener(event, release);
  }
}
