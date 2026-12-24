/** Показывает градиент только у края, за которым осталось скрытое содержимое. */
export function mountScrollFades(page: HTMLElement, signal: AbortSignal): void {
  for (const area of page.querySelectorAll<HTMLElement>(
    ".threads__feed,.ai-chat__body,.tags-dialog__body,.ai-access"
  )) {
    const sync = () => {
      area.classList.toggle("fade-top", area.scrollTop > 2);
      area.classList.toggle(
        "fade-bottom",
        area.scrollHeight - area.clientHeight - area.scrollTop > 2
      );
    };
    sync();
    const resize = new ResizeObserver(sync);
    resize.observe(area);
    const changes = new MutationObserver(sync);
    changes.observe(area, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden", "open"],
    });
    area.addEventListener("scroll", sync, { signal, passive: true });
    signal.addEventListener(
      "abort",
      () => {
        resize.disconnect();
        changes.disconnect();
      },
      { once: true }
    );
  }
}
