/** Показываем блоки один раз при открытии заметки и по мере прокрутки. */
export function mountBlockReveal(region: HTMLElement, signal: AbortSignal) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const animations = new Map<Element, Animation>();
  let body: HTMLElement | null = null;

  const observer = new IntersectionObserver((entries) => {
    if (signal.aborted) return;
    const visible = entries.filter((entry) => entry.isIntersecting);
    // Даже для плотных списков ограничиваем ожидание последней строки.
    const step = Math.min(65, 500 / Math.max(1, visible.length - 1));
    visible.forEach(({ target }, index) => {
      observer.unobserve(target);
      if (!target.classList.contains("notebook__block_pending")) return;
      target.classList.remove("notebook__block_pending");
      if (reduced.matches || target.matches(":focus-within, [data-moving]")) return;
      const animation = target.animate(
        [
          { opacity: 0, translate: "0 10px" },
          { opacity: 1, translate: "0 -1px", offset: 0.8 },
          { opacity: 1, translate: "0 0" },
        ],
        {
          duration: 420,
          delay: index * step,
          easing: "cubic-bezier(.22,.68,.28,1)",
          fill: "backwards",
        }
      );
      animations.set(target, animation);
      animation.onfinish = animation.oncancel = () => animations.delete(target);
    });
  });

  function clear() {
    observer.disconnect();
    observer.takeRecords();
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
    body
      ?.querySelectorAll(".notebook__block_pending")
      .forEach((block) => block.classList.remove("notebook__block_pending"));
  }

  function interrupt(event: Event) {
    const block = event.target instanceof Element && event.target.closest("[data-block]");
    if (!block) return;
    block.classList.remove("notebook__block_pending");
    animations.get(block)?.cancel();
  }

  region.addEventListener("focusin", interrupt, { signal });
  region.addEventListener("pointerdown", interrupt, { signal });
  reduced.addEventListener("change", clear, { signal });
  signal.addEventListener("abort", clear, { once: true });

  return (animate = true) => {
    const next = region.querySelector<HTMLElement>("[data-note-body]");
    if (next === body) return;
    clear();
    body = next;
    if (!animate || !body || reduced.matches) return;
    for (const block of body.querySelectorAll(":scope > [data-block]")) {
      block.classList.add("notebook__block_pending");
      observer.observe(block);
    }
  };
}
