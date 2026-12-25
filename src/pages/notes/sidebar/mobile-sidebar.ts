/** Переключает уже отрисованное дерево между выдвижной панелью и обычным сайдбаром. */
export function mountMobileSidebar(page: HTMLElement, signal: AbortSignal): () => boolean {
  const sidebar = page.querySelector<HTMLElement>("#notes-sidebar")!;
  const toggle = page.querySelector<HTMLButtonElement>(".header__drawer")!;
  const close = sidebar.querySelector<HTMLButtonElement>(".sidebar__close")!;
  const backdrop = page.querySelector<HTMLElement>(".sidebar-backdrop")!;
  const header = page.querySelector<HTMLElement>(".header")!;
  const main = page.querySelector<HTMLElement>("[data-notes-main]")!;
  const mobile = window.matchMedia("(max-width: 800px)");

  const chat = page.querySelector<HTMLDialogElement>(".ai-chat")!;

  /** Боковая панель перекрывает чат, а мобильный чат перекрывает редактор. */
  function syncLayers() {
    const open = sidebar.classList.contains("sidebar_open");
    header.inert = chat.inert = open;
    main.inert = open || (mobile.matches && chat.open);
  }
  const layers = new MutationObserver(syncLayers);
  layers.observe(chat, { attributes: true, attributeFilter: ["open"] });
  signal.addEventListener("abort", () => layers.disconnect(), { once: true });

  const fold = sidebar.querySelector<HTMLButtonElement>(".sidebar-fold")!;
  const library = sidebar.querySelector<HTMLElement>(".sidebar__library")!;
  function syncFold() {
    const folded = sidebar.classList.contains("sidebar_folded") && !mobile.matches;
    library.inert = folded;
    fold.ariaExpanded = String(!folded);
    fold.ariaLabel = folded ? "Развернуть список заметок" : "Свернуть список заметок";
  }
  fold.onclick = () => {
    sidebar.classList.toggle("sidebar_folded");
    syncFold();
  };
  sidebar.querySelector(".sidebar__nav")!.addEventListener(
    "click",
    (event) => {
      if (mobile.matches || !(event.target instanceof Element)) return;
      if (event.target.closest("a[data-link]")) {
        sidebar.classList.remove("sidebar_folded");
        syncFold();
      }
    },
    { signal }
  );
  mobile.addEventListener("change", syncFold, { signal });

  /**
   * Открывает или закрывает боковую панель на узком экране.
   * Пока панель открыта, шапка и редактор не получают фокус.
   *
   * @param open `true`, чтобы выдвинуть панель.
   */
  function setOpen(open: boolean): void {
    sidebar.classList.toggle("sidebar_open", open);
    sidebar.inert = mobile.matches && !open;
    syncLayers();
    backdrop.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) close.focus({ preventScroll: true });
  }

  /** Закрывает панель и возвращает фокус на кнопку в шапке. */
  function dismiss(): boolean {
    if (!sidebar.classList.contains("sidebar_open")) return false;
    setOpen(false);
    toggle.focus({ preventScroll: true });
    return true;
  }

  setOpen(false);
  // При восстановлении страницы Safari может вернуть фокус первой кнопке шапки.
  document.addEventListener("keydown", () => header.classList.add("header_keyboard"), {
    once: true,
    signal,
  });
  toggle.addEventListener("click", () => setOpen(true), { signal });
  backdrop.addEventListener("click", dismiss, { signal });
  close.addEventListener("click", dismiss, { signal });
  sidebar.addEventListener(
    "click",
    (event) => {
      if (!mobile.matches || event.defaultPrevented || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>("a[data-link]");
      if (link) {
        if (link.closest(".sidebar__nav")) return;
        if (
          event.button === 0 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey &&
          !link.hasAttribute("download") &&
          (!link.target || link.target === "_self") &&
          link.origin === location.origin
        ) {
          dismiss();
        }
        return;
      }
      if (
        event.target.closest(
          "button:is([data-new-note], [data-tags-manage], [data-calendar], [data-ai-open], [data-bell]):enabled"
        )
      ) {
        dismiss();
      }
    },
    // Снимаем inert и возвращаем фокус до того, как действие откроет диалог.
    { capture: true, signal }
  );
  mobile.addEventListener("change", () => setOpen(false), { signal });
  return dismiss;
}
