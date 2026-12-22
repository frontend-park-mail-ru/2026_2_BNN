/** Позиционирует всплывающее окно рядом с кнопкой в пределах экрана. */
export function mountAnchoredPopover(
  panel: HTMLElement,
  signal: AbortSignal,
  {
    align = "end",
    maxHeight = Infinity,
    sideRegion,
  }: {
    align?: "start" | "end";
    maxHeight?: number;
    sideRegion?: HTMLElement;
  } = {}
) {
  let anchor: HTMLElement | null = null;
  let originalControls: string | null = null;
  const viewport = window.visualViewport;

  function close(restoreFocus = false): void {
    const previous = anchor;
    anchor = null;
    panel.hidden = true;
    previous?.setAttribute("aria-expanded", "false");
    previous?.removeAttribute("aria-activedescendant");
    if (previous && panel.id) {
      if (originalControls === null) previous.removeAttribute("aria-controls");
      else previous.setAttribute("aria-controls", originalControls);
    }
    if (restoreFocus && previous?.isConnected) previous.focus({ preventScroll: true });
  }

  function position(): void {
    if (!anchor) return;
    if (!anchor.isConnected || !anchor.getClientRects().length) {
      close();
      return;
    }

    const gap = 6;
    const inset = 8;
    const left = (viewport?.offsetLeft ?? 0) + inset;
    const right = left + (viewport?.width ?? window.innerWidth) - 2 * inset;
    const top = (viewport?.offsetTop ?? 0) + inset;
    const bottom = top + (viewport?.height ?? window.innerHeight) - 2 * inset;
    const trigger = anchor.getBoundingClientRect();
    panel.style.maxWidth = `${right - left}px`;
    // Если справа хватает места, выравниваем меню по краю соседней области.
    if (sideRegion) {
      const x = sideRegion.getBoundingClientRect().left + inset;
      if (x >= trigger.right + gap && x + panel.offsetWidth <= right) {
        panel.removeAttribute("data-opens-above");
        panel.style.maxHeight = `${Math.min(maxHeight, bottom - top)}px`;
        panel.style.left = `${x}px`;
        panel.style.top = `${Math.max(top, Math.min(trigger.top, bottom - panel.offsetHeight))}px`;
        return;
      }
    }

    const below = bottom - trigger.bottom - gap;
    const above = trigger.top - top - gap;
    const opensAbove = Math.min(maxHeight, panel.scrollHeight) > below && above > below;
    const available = Math.min(maxHeight, Math.max(0, opensAbove ? above : below));
    panel.style.maxHeight = `${available}px`;
    panel.toggleAttribute("data-opens-above", opensAbove);

    const x = Math.max(
      left,
      Math.min(
        align === "start" ? trigger.left : trigger.right - panel.offsetWidth,
        right - panel.offsetWidth
      )
    );
    const y = opensAbove ? trigger.top - gap - panel.offsetHeight : trigger.bottom + gap;
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }

  document.addEventListener(
    "pointerdown",
    ({ target }) => {
      if (anchor && target instanceof Node && !panel.contains(target) && !anchor.contains(target)) {
        close();
      }
    },
    { signal }
  );
  document.addEventListener(
    "scroll",
    ({ target }) => {
      if (anchor && target instanceof Node && (target === document || target.contains(anchor))) {
        close();
      }
    },
    { capture: true, signal }
  );
  window.addEventListener("resize", position, { signal });
  viewport?.addEventListener("resize", position, { signal });
  viewport?.addEventListener("scroll", position, { signal });

  return {
    isOpen: () => anchor !== null,
    isAnchor: (trigger: HTMLElement) => anchor === trigger,
    open(trigger: HTMLElement): void {
      close();
      anchor = trigger;
      originalControls = trigger.getAttribute("aria-controls");
      if (panel.id) anchor.setAttribute("aria-controls", panel.id);
      anchor.setAttribute("aria-expanded", "true");
      panel.hidden = false;
      position();
      if (trigger.matches(":focus-visible")) {
        panel.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
      }
    },
    close,
    reposition: position,
  };
}
