import type { NoteRole } from "@/types/note";
import { mountAnchoredPopover } from "@/components/anchored-popover";

/** Открывает одно меню публикации из редактора или списка заметок. */
export function mountShareMenu(options: {
  page: HTMLElement;
  getRole: (id: string) => NoteRole | null | undefined;
  onExportPdf: (id: string) => void;
  onCollaborate: (id: string) => void;
  showToast: (message: string) => void;
}) {
  const panel = options.page.querySelector<HTMLElement>("[data-share-popover]")!;
  const collaboration = panel.querySelector<HTMLButtonElement>("[data-collaboration-open]")!;
  const label = panel.querySelector<HTMLElement>("[data-collaboration-role-label]")!;
  const events = new AbortController();
  const popover = mountAnchoredPopover(panel, events.signal);
  let note: { id: string; title: string } | undefined;

  function close(restoreFocus = false): void {
    popover.close(restoreFocus);
    note = undefined;
  }

  function syncRole(): void {
    if (!popover.isOpen()) return;
    renderRole();
    popover.reposition();
  }

  function renderRole(): void {
    const role = note && options.getRole(note.id);
    collaboration.hidden = note?.id === "new" || role !== "owner";
    const text =
      role === "editor"
        ? "Доступ на редактирование"
        : role === "viewer"
          ? "Доступ на просмотр"
          : "";
    if (label.textContent !== text) label.textContent = text;
    label.hidden = !text;
  }

  function open(anchor: HTMLElement, id: string | undefined, title: string): void {
    if (popover.isAnchor(anchor)) {
      close(true);
      return;
    }
    if (!id) {
      options.showToast("Сначала сохраните заметку");
      return;
    }
    note = { id, title };
    renderRole();
    popover.open(anchor);
  }

  panel.addEventListener(
    "click",
    ({ target }) => {
      if (!(target instanceof Element)) return;
      if (!note) return;
      const { id, title } = note;
      if (target.closest("[data-export-pdf]")) {
        close(true);
        options.onExportPdf(id);
        return;
      }
      if (target.closest("[data-collaboration-open]")) {
        close(true);
        if (options.getRole(id) === "owner") options.onCollaborate(id);
        return;
      }
      const provider = target.closest<HTMLElement>("[data-share-provider]")?.dataset.shareProvider;
      if (provider !== "telegram" && provider !== "vk" && provider !== "whatsapp") return;

      if (id === "new") {
        close(true);
        options.showToast("Сначала сохраните заметку");
        return;
      }

      const noteUrl = new URL(`/notes/${encodeURIComponent(id)}`, window.location.origin);
      const destinations = {
        telegram: "https://t.me/share/url",
        vk: "https://vk.com/share.php",
        whatsapp: "https://wa.me/",
      };
      const destination = new URL(destinations[provider]);
      if (provider === "whatsapp") {
        destination.searchParams.set("text", `${title}\n${noteUrl.href}`);
      } else {
        destination.searchParams.set("url", noteUrl.href);
        if (provider === "telegram") destination.searchParams.set("text", title);
      }
      close(true);
      window.open(destination.href, "_blank", "noopener,noreferrer");
    },
    { signal: events.signal }
  );
  return {
    open,
    close,
    syncRole,
    isOpen: popover.isOpen,
    isAnchor: popover.isAnchor,
    destroy(): void {
      events.abort();
      close();
    },
  };
}
