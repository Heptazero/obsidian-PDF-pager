import { t } from "./i18n.ts";
import { setIcon, type Component, type Workspace } from "obsidian";

// Obsidian 1.16+ mirrors this body state into the native phone navigation
// layer. The old WebView controls still use the scoped focus CSS.
const NATIVE_PHONE = ".has-native-chrome.is-phone:not(.has-native-bar)";
const HIDDEN_NAV = "is-hidden-nav";

export function enterReaderFocus(document: Document): () => void {
  const body = document.body;
  let addedHiddenNav = false;
  const releaseNav = () => {
    if (addedHiddenNav) body.classList.remove(HIDDEN_NAV);
    addedHiddenNav = false;
  };
  const sync = () => {
    if (!body.matches(NATIVE_PHONE)) {
      releaseNav();
    } else if (!body.classList.contains(HIDDEN_NAV)) {
      body.classList.add(HIDDEN_NAV);
      addedHiddenNav = true;
    }
  };
  body.classList.add("pdf-pager-focus-mode");
  sync();
  // Obsidian can restore navigation on a tap or a keyboard transition.
  const observer = new MutationObserver(sync);
  observer.observe(body, { attributes: true, attributeFilter: ["class"] });
  return () => {
    observer.disconnect();
    releaseNav();
    body.classList.remove("pdf-pager-focus-mode");
  };
}

function nativeOverlap(document: Document, bottom: number): number {
  const body = document.body;
  const view = document.defaultView;
  if (!view || !body.matches(NATIVE_PHONE) || body.classList.contains(HIDDEN_NAV)) return 0;
  const value = view.getComputedStyle(body).getPropertyValue("--native-toolbar-clearance").trim();
  // The native bridge supplies pixels after layout. Use the host's fallback
  // while waiting, and subtract any space already reserved outside the pane.
  const height = value.endsWith("px") ? Number.parseFloat(value) : NaN;
  const clearance = Number.isFinite(height) ? height : 76;
  return Math.max(0, clearance - Math.max(0, view.innerHeight - bottom));
}

export function watchReaderToolbar(lifetime: Component, host: HTMLElement, workspace: Workspace, epubPane?: HTMLElement): void {
  const document = host.ownerDocument;
  const selector = ".mobile-navbar, .mobile-toolbar";
  const keepTop = !!epubPane;
  let header: HTMLElement | null = null;
  let hasNativeHeader = false;
  const view = document.defaultView;
  const orientation = view?.matchMedia("(orientation: portrait)");
  let frame = 0;
  let bars: HTMLElement[] | undefined;
  let inset = -1;
  let screenTop: number | undefined;
  let width = 0;
  let topOffset: number | undefined;
  let dragTop: number | undefined;
  let portrait = orientation?.matches;
  let focused = false;
  const update = () => {
    const bounds = host.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1) return;
    if (keepTop) {
      const nextPortrait = orientation?.matches;
      const nextWidth = document.documentElement.clientWidth;
      const nextFocused = host.classList.contains("is-focus");
      const paneTop = epubPane?.getBoundingClientRect().top ?? bounds.top;
      const currentHeader = header;
      const style = currentHeader ? getComputedStyle(currentHeader) : null;
      const headerBottom = currentHeader && style?.display !== "none" && style?.visibility === "visible" && style.opacity !== "0"
        ? currentHeader.getBoundingClientRect().bottom : paneTop;
      const nativeTop = Math.max(paneTop, headerBottom);
      const nextTop = hasNativeHeader ? nativeTop
        : screenTop === undefined || portrait !== nextPortrait || width !== nextWidth || nextFocused !== focused
          ? bounds.top : screenTop;
      if (screenTop !== nextTop) {
        screenTop = nextTop;
        host.setCssProps({ "--epub-viewport-screen-top": `${screenTop}px` });
      }
      focused = nextFocused;
      width = nextWidth;
      portrait = nextPortrait;
      const offset = nextTop - bounds.top;
      if (offset !== topOffset) {
        topOffset = offset;
        host.setCssProps({ "--epub-viewport-top-offset": `${offset}px` });
      }
    }
    const top = keepTop ? screenTop ?? bounds.top : bounds.top;
    if (dragTop !== top) {
      dragTop = top;
      host.setCssProps({ "--pager-drag-min-top": `max(0px, calc(env(safe-area-inset-top, 0px) - ${top}px))` });
    }
    let covered = nativeOverlap(document, bounds.bottom);
    for (const bar of bars ?? []) {
      const rect = bar.getBoundingClientRect();
      const style = getComputedStyle(bar);
      if (!rect.width || !rect.height || style.visibility !== "visible" || style.opacity === "0") continue;
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom || rect.right <= bounds.left || rect.left >= bounds.right) continue;
      // An editor toolbar can move above the software keyboard during a view switch.
      // Only a bar near the bottom can reserve space there for the reader.
      if (bounds.bottom - rect.bottom > Math.max(32, rect.height / 2)) continue;
      covered = Math.max(covered, bounds.bottom - rect.top);
    }
    covered = Math.min(Math.ceil(covered), Math.max(0, Math.floor(bounds.height) - 1));
    if (inset === covered) return;
    inset = covered;
    host.setCssProps({ "--pager-toolbar-overlap": `${inset}px` });
  };
  const scheduleUpdate = () => {
    if (frame || !view) return;
    frame = view.requestAnimationFrame(() => { frame = 0; update(); });
  };
  const resize = new ResizeObserver(scheduleUpdate);
  const attributes = new MutationObserver(scheduleUpdate);
  const refresh = () => {
    const next = Array.from(document.querySelectorAll<HTMLElement>(selector));
    const nextHeader = epubPane?.querySelector<HTMLElement>(":scope > .view-header") ?? null;
    if (!bars || nextHeader !== header || next.length !== bars.length || next.some((bar, index) => bar !== bars?.[index])) {
      for (const bar of bars ?? []) resize.unobserve(bar);
      if (header) resize.unobserve(header);
      attributes.disconnect();
      bars = next;
      header = nextHeader;
      const watched = new Set<HTMLElement>();
      if (header) {
        hasNativeHeader = true;
        resize.observe(header);
        watched.add(header);
      }
      for (const bar of bars) {
        resize.observe(bar);
        for (let element: HTMLElement | null = bar; element; element = element.parentElement) watched.add(element);
      }
      // Wrapper transforms and keyboard variables can move a bar without resizing it.
      for (let element = host.parentElement; element; element = element.parentElement) watched.add(element);
      for (const element of watched) {
        attributes.observe(element, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
      }
    }
    update();
  };
  resize.observe(host);
  refresh();
  lifetime.registerEvent(workspace.on("layout-change", refresh));
  lifetime.registerDomEvent(document, "transitionend", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target === header || target.closest(selector) || bars?.some((bar) => target.contains(bar)) || target.contains(host)) refresh();
  });
  const viewport = view?.visualViewport;
  if (viewport) {
    viewport.addEventListener("resize", scheduleUpdate);
    viewport.addEventListener("scroll", scheduleUpdate);
    lifetime.register(() => {
      viewport.removeEventListener("resize", scheduleUpdate);
      viewport.removeEventListener("scroll", scheduleUpdate);
    });
  }
  const paneChildren = epubPane ? new MutationObserver(refresh) : undefined;
  if (epubPane) paneChildren?.observe(epubPane, { childList: true });
  lifetime.registerDomEvent(document, "visibilitychange", refresh);
  lifetime.register(() => {
    view?.cancelAnimationFrame(frame);
    resize.disconnect();
    attributes.disconnect();
    paneChildren?.disconnect();
    host.style.removeProperty("--pager-toolbar-overlap");
    host.style.removeProperty("--pager-drag-min-top");
    if (keepTop) {
      host.style.removeProperty("--epub-viewport-screen-top");
      host.style.removeProperty("--epub-viewport-top-offset");
    }
  });
}

export function setFocusButton(button: HTMLElement, focused: boolean): void {
  const label = focused ? t("退出专注模式") : t("进入专注模式");
  setIcon(button, focused ? "minimize-2" : "maximize-2");
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(focused));
  button.title = label;
}

export function bindReaderDrag(lifetime: Component, viewport: HTMLElement, element: HTMLElement, handle: HTMLElement, rail = false): () => void {
  let press: { id: number; x: number; y: number; offsetX: number; offsetY: number } | null = null;
  let timer: number | undefined;
  let suppressClick = false;
  handle.addClass("pager-drag-handle");
  const reset = () => {
    window.clearTimeout(timer);
    press = null;
    element.removeClass("is-dragging");
  };
  const measure = () => {
    if (element.offsetWidth && element.offsetHeight) {
      element.setCssProps({ "--pager-drag-width": `${element.offsetWidth}px`, "--pager-drag-height": `${element.offsetHeight}px` });
    }
  };
  const resize = new ResizeObserver(measure);
  resize.observe(element);
  lifetime.register(() => { reset(); resize.disconnect(); });
  lifetime.registerDomEvent(handle, "pointerdown", (event) => {
    event.stopPropagation();
    if (!event.isPrimary || event.button !== 0) return;
    reset();
    suppressClick = false;
    const { left, top } = element.getBoundingClientRect();
    press = { id: event.pointerId, x: event.clientX, y: event.clientY,
      offsetX: event.clientX - left, offsetY: event.clientY - top };
    const start = () => {
      suppressClick = true;
      handle.setPointerCapture(event.pointerId);
      element.addClass("is-dragging");
    };
    if (rail && event.pointerType !== "mouse") timer = window.setTimeout(start, 500);
    else if (!rail) start();
  });
  lifetime.registerDomEvent(handle, "pointermove", (event) => {
    if (!press || event.pointerId !== press.id) return;
    event.stopPropagation();
    if (!element.hasClass("is-dragging")) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 8) return;
      if (event.pointerType !== "mouse") { reset(); return; }
      suppressClick = true;
      handle.setPointerCapture(event.pointerId);
      element.addClass("is-dragging");
    }
    const { left, top, height } = viewport.getBoundingClientRect();
    const y = event.clientY - top;
    const horizontal = rail && (y < 44 || y > height - 44);
    const changed = horizontal !== element.hasClass("is-horizontal");
    element.toggleClass("is-horizontal", horizontal);
    if (changed) {
      press.offsetX = element.offsetWidth / 2;
      press.offsetY = element.offsetHeight / 2;
    }
    measure();
    element.setCssProps({
      "--pager-drag-left": `${event.clientX - left - press.offsetX}px`,
      "--pager-drag-top": `${y - press.offsetY}px`,
    });
    element.addClass("is-placed");
  });
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    lifetime.registerDomEvent(handle, event, (event) => {
      if (event.type === "lostpointercapture" && event.target !== handle) return;
      if (press?.id === event.pointerId) reset();
    });
  }
  lifetime.registerDomEvent(handle, "pointerleave", () => {
    if (!element.hasClass("is-dragging")) reset();
  });
  lifetime.registerDomEvent(handle, "click", (event) => {
    if (suppressClick && event.detail !== 0) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  lifetime.registerDomEvent(handle, "contextmenu", (event) => event.preventDefault());
  for (const event of ["touchstart", "touchmove"] as const) {
    lifetime.registerDomEvent(handle, event, (event) => event.stopPropagation(), { passive: true });
  }
  return () => {
    reset();
    element.removeClass("is-placed", "is-horizontal");
  };
}

export function createPanelHeader(panel: HTMLElement, title: string, close: () => void, openSettings: () => void): HTMLElement {
  const row = panel.createDiv("pager-panel-heading");
  const handle = row.createDiv("pager-panel-grip");
  const icon = handle.createSpan({ attr: { "aria-hidden": "true" } });
  setIcon(icon, "grip-horizontal");
  handle.createSpan({ text: title });
  const label = t("打开 Pager HZ 设置");
  const settings = row.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": label, title: label } });
  setIcon(settings, "settings");
  settings.addEventListener("click", openSettings);
  const button = row.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": t("关闭阅读设置"), title: t("关闭阅读设置") } });
  setIcon(button, "x");
  button.addEventListener("click", close);
  return handle;
}
