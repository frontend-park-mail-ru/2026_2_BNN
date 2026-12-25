import { publicLink } from "./public-link";
import { inviteUrl } from "@/utils/note-invite";
import { isUuid } from "@/utils/uuid";
import type { NoteRole } from "@/types/note";
import { mountAnchoredPopover } from "@/components/anchored-popover";

/** Открывает одно меню публикации из редактора или списка заметок. */
export function mountShareMenu(options: {
  page: HTMLElement;
  getRole: (id: string) => NoteRole | null | undefined;
  onCollaborate: (id: string) => void;
  onExportMarkdown: (id: string, title: string) => Promise<void>;
  onExportPdf: (id: string, title: string) => void;
  showToast: (message: string, isError?: boolean) => void;
}) {
  const panel = options.page.querySelector<HTMLElement>("[data-share-popover]")!;
  const collaboration = panel.querySelector<HTMLButtonElement>("[data-collaboration-open]")!;
  const exportLabel = panel.querySelector<HTMLElement>("[data-markdown-label]")!;
  const exportButton = panel.querySelector<HTMLButtonElement>("[data-export-markdown]")!;
  const events = new AbortController();
  const popover = mountAnchoredPopover(panel, events.signal);
  let note: { id: string; title: string } | undefined;

  const links = publicLink(panel, events.signal, () => popover.reposition(), options.showToast);
  const back = panel.querySelector<HTMLButtonElement>("[data-share-back]")!;
  const publicButton = panel.querySelector<HTMLButtonElement>('[data-share-next="public"]')!;
  const manage = panel.querySelector<HTMLButtonElement>('[data-share-next="manage"]')!;
  let screen = "home";
  function show(next: string, deliver?: (url: string) => void) {
    if (!note) return;
    if ((next === "public" || next === "manage") && options.getRole(note.id) !== "owner")
      next = "home";
    screen = next;
    links.reset();
    back.hidden = next === "home";
    panel.querySelector("#share-popover-title")!.textContent =
      next === "home"
        ? "Поделиться"
        : next === "access"
          ? "Предоставить доступ"
          : next === "public"
            ? "Поделиться заметкой"
            : "Управление ссылкой";
    panel.querySelector("[data-share-hint]")!.textContent =
      next === "public"
        ? "По публичной ссылке заметку можно читать без входа."
        : "Для совместной работы потребуется аккаунт.";
    for (const section of panel.querySelectorAll<HTMLElement>("[data-share-screen]")) {
      section.hidden =
        section.dataset.shareScreen !==
        (next === "access" || next === "public" ? "channels" : next);
    }
    manage.hidden = next !== "public";
    renderRole();
    if (next === "manage") links.open(note.id, deliver);
    panel.scrollTop = 0;
    popover.reposition();
  }

  function close(restoreFocus = false): void {
    popover.close(restoreFocus);
    links.reset();
    note = undefined;
  }

  function syncRole(): void {
    if (!popover.isOpen()) return;
    renderRole();
    popover.reposition();
  }

  function renderRole(): void {
    const role = note && options.getRole(note.id);
    publicButton.hidden = role !== "owner";
    if (role !== "owner" && (screen === "public" || screen === "manage")) return show("home");
    collaboration.hidden = role !== "owner" || screen !== "access";
    exportButton.hidden = !isUuid(note?.id);
  }

  async function exportMarkdown(id: string, title: string): Promise<void> {
    exportButton.disabled = true;
    exportLabel.textContent = "Скачиваем…";
    exportButton.setAttribute("aria-busy", "true");
    try {
      await options.onExportMarkdown(id, title);
    } finally {
      exportButton.disabled = false;
      exportLabel.textContent = "Экспорт в Markdown";
      exportButton.removeAttribute("aria-busy");
    }
  }

  function open(anchor: HTMLElement, id: string | undefined, title: string): void {
    if (popover.isAnchor(anchor)) {
      close(true);
      return;
    }
    if (!id || id === "new") {
      options.showToast("Сначала сохраните заметку", true);
      return;
    }
    note = { id, title };
    show("home");
    popover.open(anchor);
  }

  panel.addEventListener(
    "click",
    async ({ target }) => {
      if (!(target instanceof Element)) return;
      if (!note) return;
      const { id, title } = note;
      if (target.closest("[data-share-close]")) return close(true);
      if (target.closest("[data-share-back]")) return show(screen === "manage" ? "public" : "home");
      const next = target.closest<HTMLElement>("[data-share-next]")?.dataset.shareNext;
      if (next) return show(next);
      const action = target.closest<HTMLElement>("[data-public-action]")?.dataset.publicAction;
      if (action && screen === "manage" && options.getRole(id) === "owner")
        return links.action(action);
      if (target.closest("[data-export-markdown]")) {
        if (!exportButton.hidden && !exportButton.disabled) void exportMarkdown(id, title);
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

      if (screen === "public") {
        return show("manage", (url) => {
          if (
            !popover.isOpen() ||
            note?.id !== id ||
            screen !== "manage" ||
            options.getRole(id) !== "owner"
          )
            return;
          const popup = window.open("about:blank", "_blank");
          if (!popup) {
            options.showToast("Разрешите открытие вкладок или скопируйте ссылку.", true);
            return;
          }
          popup.opener = null;
          send(popup, url);
          close(true);
        });
      }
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
      send(popup, noteUrl);
      function send(popup: Window, noteUrl: string) {
        const destinations = {
          telegram: "https://t.me/share/url",
          vk: "https://vk.com/share.php",
          whatsapp: "https://wa.me/",
        };
        const destination = new URL(destinations[provider as keyof typeof destinations]);
        if (provider === "whatsapp") {
          destination.searchParams.set("text", `${title}\n${noteUrl}`);
        } else {
          destination.searchParams.set("url", noteUrl);
          if (provider === "telegram") destination.searchParams.set("text", title);
        }
        popup.location.replace(destination.href);
      }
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
