import { inviteUrl } from "@/utils/note-invite";
import type { NoteRole } from "@/types/note";
import { mountAnchoredPopover } from "@/components/anchored-popover";

/** Открывает одно меню публикации из редактора или списка заметок. */
export function mountShareMenu(options: {
  page: HTMLElement;
  getRole: (id: string) => NoteRole | null | undefined;
  onCollaborate: (id: string) => void;
  onExportMarkdown: (id: string) => Promise<void>;
  onExportPdf: (id: string, title: string) => void;
  showToast: (message: string, isError?: boolean) => void;
}) {
  const panel = options.page.querySelector<HTMLElement>("[data-share-popover]")!;
  const collaboration = panel.querySelector<HTMLButtonElement>("[data-collaboration-open]")!;
  const label = panel.querySelector<HTMLElement>("[data-collaboration-role-label]")!;
  const exportLabel = panel.querySelector<HTMLElement>("[data-markdown-label]")!;
  const exportButton = panel.querySelector<HTMLButtonElement>("[data-export-markdown]")!;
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
    collaboration.hidden = role !== "owner";
    exportButton.hidden = !note || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(note.id);
    const text =
      role === "editor"
        ? "Доступ на редактирование"
        : role === "viewer"
          ? "Доступ на просмотр"
          : "";
    label.textContent =
      role === "owner"
        ? "Любой со ссылкой сможет получить доступ на просмотр."
        : [text, "Ссылка доступна только участникам."].filter(Boolean).join(". ");
    label.hidden = false;
  }

  async function exportMarkdown(id: string): Promise<void> {
    exportButton.disabled = true;
    exportLabel.textContent = "Скачиваем…";
    exportButton.setAttribute("aria-busy", "true");
    try {
      await options.onExportMarkdown(id);
    } finally {
      exportButton.disabled = false;
      exportLabel.textContent = "Скачать Markdown";
      exportButton.removeAttribute("aria-busy");
    }
  }

  function open(anchor: HTMLElement, id: string | undefined, title: string): void {
    if (popover.isAnchor(anchor)) {
      close(true);
      return;
    }
    if (!id || id === "new") {
      options.showToast("Сначала сохраните заметку");
      return;
    }
    note = { id, title };
    renderRole();
    popover.open(anchor);
  }

  panel.addEventListener(
    "click",
    async ({ target }) => {
      if (!(target instanceof Element)) return;
      if (!note) return;
      const { id, title } = note;
      if (target.closest("[data-export-markdown]")) {
        if (!exportButton.hidden && !exportButton.disabled) void exportMarkdown(id);
        return;
      }
      if (target.closest("[data-collaboration-open]")) {
        close(true);
        if (options.getRole(id) === "owner") options.onCollaborate(id);
        return;
      }
      if (target.closest("[data-export-pdf]")) {
        close(true);
        options.onExportPdf(id, title);
        return;
      }
      const provider = target.closest<HTMLElement>("[data-share-provider]")?.dataset.shareProvider;
      if (provider !== "telegram" && provider !== "vk" && provider !== "whatsapp") return;

      const owner = options.getRole(id) === "owner";
      const popup = window.open("about:blank", "_blank");
      if (!popup) {
        options.showToast("Разрешите открытие новой вкладки или скопируйте ссылку.", true);
        return;
      }
      popup.opener = null;
      close(true);
      let noteUrl: string;
      try {
        noteUrl = owner
          ? await inviteUrl(id)
          : new URL("/notes/" + encodeURIComponent(id), location.origin).href;
        if (events.signal.aborted) {
          popup.close();
          return;
        }
      } catch {
        popup.close();
        options.showToast("Не удалось получить ссылку. Попробуйте ещё раз.", true);
        return;
      }
      const destinations = {
        telegram: "https://t.me/share/url",
        vk: "https://vk.com/share.php",
        whatsapp: "https://wa.me/",
      };
      const destination = new URL(destinations[provider]);
      if (provider === "whatsapp") {
        destination.searchParams.set("text", `${title}\n${noteUrl}`);
      } else {
        destination.searchParams.set("url", noteUrl);
        if (provider === "telegram") destination.searchParams.set("text", title);
      }
      popup.location.replace(destination.href);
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
