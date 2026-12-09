/** Заполняет строки короткими тегами, которые входят в оставшееся место. */
export function mountTagLayout(region: HTMLElement) {
  let list: HTMLElement | null = null;
  let tags: HTMLElement[] = [];
  let previousWidth = 0;
  const events = new AbortController();

  function layout(): void {
    if (!list) return;
    const style = getComputedStyle(list);
    const width =
      Number.parseFloat(style.width) -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight);
    if (!(width > 0) || width === previousWidth) return;
    previousWidth = width;

    const gap = Number.parseFloat(style.columnGap) || 0;
    const remaining = tags.map((tag) => ({
      tag,
      width: Number.parseFloat(getComputedStyle(tag).width),
    }));
    const ordered: HTMLElement[] = [];
    let free = width;
    while (remaining.length) {
      const fitting = remaining.findIndex((item) => item.width <= free);
      if (fitting < 0) free = width;
      const [item] = remaining.splice(Math.max(0, fitting), 1);
      ordered.push(item.tag);
      free -= item.width + gap;
    }

    const focused = document.activeElement;
    ordered.forEach((tag, index) => {
      const current = list?.children[index];
      if (current && current !== tag) list?.insertBefore(tag, current);
    });
    if (
      focused instanceof HTMLElement &&
      list.contains(focused) &&
      document.activeElement !== focused
    ) {
      focused.focus({ preventScroll: true });
    }
  }

  const observer = new ResizeObserver(layout);
  document.fonts.addEventListener(
    "loadingdone",
    () => {
      previousWidth = 0;
      layout();
    },
    { signal: events.signal }
  );

  function refresh(): void {
    observer.disconnect();
    list = region.querySelector(".tag-filter__list");
    tags = Array.from(list?.querySelectorAll<HTMLElement>("[data-tag-filter]") ?? []);
    previousWidth = 0;
    if (!list) return;
    layout();
    observer.observe(list);
  }

  refresh();

  return {
    refresh,
    destroy() {
      events.abort();
      observer.disconnect();
    },
  };
}
