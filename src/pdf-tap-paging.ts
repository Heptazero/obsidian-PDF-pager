const INTERACTIVE = "a, button, input, textarea, select, [role='button'], [contenteditable], .annotationLayer section, .annotationEditorLayer";

// Leave the operating system and Obsidian's horizontal edge gestures alone.
export function outsideReaderGestureEdges(x: number, document: Document): boolean {
  return x >= 22 && x <= document.documentElement.clientWidth - 22;
}

export function readerTapZone(x: number, bounds: Pick<DOMRect, "left" | "width">): -1 | 0 | 1 {
  const fraction = (x - bounds.left) / bounds.width;
  return fraction < 0.4 ? -1 : fraction > 0.6 ? 1 : 0;
}

export function bindPdfTapPaging(
  container: HTMLElement,
  isEnabled: () => boolean,
  turn: (direction: -1 | 1) => void,
  togglePanel: () => void,
): () => void {
  const document = container.ownerDocument;
  let press: { id: number; x: number; y: number; at: number } | null = null;

  function cancel(): void { press = null; }

  function start(event: TouchEvent): void {
    cancel();
    if (!isEnabled() || event.defaultPrevented || event.touches.length !== 1) return;
    const target = event.target as Element | null;
    if (target?.closest?.(INTERACTIVE) || document.getSelection()?.isCollapsed === false) return;
    const touch = event.touches[0];
    // Keep the system and Obsidian sidebar gesture edges available.
    if (!outsideReaderGestureEdges(touch.clientX, document)) return;
    press = { id: touch.identifier, x: touch.clientX, y: touch.clientY, at: event.timeStamp };
  }

  function withinTapDistance(touch: Touch): boolean {
    return !!press && touch.identifier === press.id
      && Math.hypot(touch.clientX - press.x, touch.clientY - press.y) < 10;
  }

  function move(event: TouchEvent): void {
    if (event.touches.length !== 1 || !withinTapDistance(event.touches[0])) cancel();
  }

  function end(event: TouchEvent): void {
    const touch = event.changedTouches[0];
    const isTap = press && touch && withinTapDistance(touch) && event.timeStamp - press.at < 350;
    cancel();
    if (!isTap || event.defaultPrevented || event.touches.length || !isEnabled()
      || document.getSelection()?.isCollapsed === false) return;
    const bounds = container.getBoundingClientRect();
    if (touch.clientX < bounds.left || touch.clientX >= bounds.right
      || touch.clientY < bounds.top || touch.clientY >= bounds.bottom) return;
    const zone = readerTapZone(touch.clientX, bounds);
    if (zone === 0) togglePanel();
    else turn(zone);
  }

  container.addEventListener("touchstart", start, { passive: true });
  container.addEventListener("touchmove", move, { passive: true });
  container.addEventListener("touchend", end, { passive: true });
  container.addEventListener("touchcancel", cancel, { passive: true });
  container.addEventListener("contextmenu", cancel);
  return () => {
    cancel();
    container.removeEventListener("touchstart", start);
    container.removeEventListener("touchmove", move);
    container.removeEventListener("touchend", end);
    container.removeEventListener("touchcancel", cancel);
    container.removeEventListener("contextmenu", cancel);
  };
}
