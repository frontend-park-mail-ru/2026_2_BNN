import type { NoteRole } from "@/types/note";

/** Открывает один диалог публикации из редактора или из списка заметок. */
export function mountShareMenu(options: {
  page: HTMLElement;
  getRole: (id: string) => NoteRole | null | undefined;
  onCollaborate: (id: string) => void;
  showToast: (message: string) => void;
}) {
  const dialog = options.page.querySelector<HTMLDialogElement>("[data-share-dialog]")!;
  const collaboration = dialog.querySelector<HTMLButtonElement>("[data-collaboration-open]")!;
  const label = dialog.querySelector<HTMLElement>("[data-collaboration-role-label]")!;
  const events = new AbortController();
  let note: { id: string; title: string } | undefined;

  function close(): void {
    dialog.close();
    note = undefined;
  }

  function syncRole(): void {
    const role = note && options.getRole(note.id);
    collaboration.hidden = role !== "owner";
    const text =
      role === "editor"
        ? "Доступ на редактирование"
        : role === "viewer"
          ? "Доступ на просмотр"
          : "";
    if (label.textContent !== text) label.textContent = text;
    label.hidden = !text;
  }

  function open(id: string | undefined, title: string): void {
    if (!id || id === "new") {
      options.showToast("Сначала сохраните заметку");
      return;
    }
    note = { id, title };
    syncRole();
    if (!dialog.open) dialog.showModal();
  }

  dialog.addEventListener(
    "click",
    ({ target }) => {
      if (!(target instanceof Element)) return;
      if (target === dialog || target.closest("[data-note-action-close]")) {
        close();
        return;
      }
      if (!note) return;
      const { id, title } = note;
      if (target.closest("[data-collaboration-open]")) {
        close();
        if (options.getRole(id) === "owner") options.onCollaborate(id);
        return;
      }
      const provider = target.closest<HTMLElement>("[data-share-provider]")?.dataset.shareProvider;
      if (provider !== "telegram" && provider !== "vk" && provider !== "whatsapp") return;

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
      close();
      window.open(destination.href, "_blank", "noopener,noreferrer");
    },
    { signal: events.signal }
  );
  dialog.addEventListener(
    "close",
    () => {
      if (!dialog.open) note = undefined;
    },
    { signal: events.signal }
  );

  return {
    open,
    close,
    syncRole,
    destroy(): void {
      events.abort();
      close();
    },
  };
}
