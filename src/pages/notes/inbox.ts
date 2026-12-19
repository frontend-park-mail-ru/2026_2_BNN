import { loadNote } from "@/flux/notes/note-actions";
import { api, ApiError } from "@/api";
import { authStore } from "@/flux/auth/auth-store";
import { navigate } from "@/router";
import { pushSettings, clearPush } from "@/utils/calendar-push";
import { isUuid } from "@/utils/uuid";
import { element, action } from "./calendar-ui";

interface Notice {
  id: string;
  type: string;
  actor: { login: string };
  note_id: string;
  note_title: string;
  note_available: boolean;
  created_at: string;
  read_at: string | null;
}
interface Feed {
  items: Notice[];
  next_cursor: string | null;
  unread_count: number;
}
export function mountInbox(
  page: HTMLElement,
  signal: AbortSignal,
  body: HTMLElement,
  open: () => void,
  visible: () => boolean,
  close: () => void
) {
  const user = authStore.getState().user?.id;
  const bell = page.querySelector<HTMLElement>("[data-bell]")!;
  const list = element("div", "", "feed-list"),
    status = element("small"),
    push = element("div");
  status.role = "status";
  let cursor: string | null = null,
    version = 0;
  const known = new Map<string, HTMLElement>();
  let visit = 0;
  async function openNote(id: string, fromFeed: boolean) {
    const token = ++visit;
    const url = "/notes/" + id;
    const start = location.pathname;
    if (start !== url) await loadNote(id, { retry: true });
    if (
      signal.aborted ||
      token !== visit ||
      start !== location.pathname ||
      (fromFeed && !visible())
    )
      return;
    if (visible()) close();
    if (start !== url) await navigate(url);
  }
  function notice(item: Notice) {
    const text =
      item.type === "note_reminder"
        ? "Событие календаря"
        : (item.actor?.login || "Пользователь") +
          (item.type === "note_deleted" ? " удалил заметку" : " изменил заметку");
    const button = action("", () => void read(), "feed-item");
    button.classList.toggle("unread", !item.read_at);
    button.append(
      element("small", text),
      element("strong", item.note_title || "Без названия"),
      element(
        "small",
        new Date(item.created_at)
          .toLocaleString("ru", { dateStyle: "medium", timeStyle: "short" })
          .replace(", ", " · ")
      )
    );
    if (
      item.type === "note_reminder" &&
      !item.read_at &&
      Date.parse(item.created_at) <= Date.now()
    ) {
      button.append(element("small", "◷  Время наступило", "feed-elapsed"));
    }
    if (!item.note_available) {
      button.append(
        element(
          "small",
          item.read_at ? "Заметка недоступна" : "Заметка недоступна · Отметить прочитанным"
        )
      );
      button.disabled = !!item.read_at;
    }
    async function read() {
      button.disabled = true;
      try {
        if (!item.read_at) {
          await api.request("/api/notifications/" + encodeURIComponent(item.id) + "/read", {
            method: "POST",
          });
          item.read_at = new Date().toISOString();
          if (known.get(item.id) === button) {
            const updated = notice(item);
            button.replaceWith(updated);
            known.set(item.id, updated);
          }
          void refresh();
        }
        if (visible() && !signal.aborted && item.note_available && isUuid(item.note_id)) {
          await openNote(item.note_id, true);
        }
      } catch {
        status.textContent = "Не удалось отметить уведомление прочитанным.";
      } finally {
        button.disabled = false;
      }
    }
    return button;
  }
  const more = action("Показать ещё", () => void refresh(true));
  async function refresh(append = false) {
    if (document.hidden || signal.aborted || more.disabled) return;
    const full = visible(),
      n = ++version;
    const query = new URLSearchParams({ limit: full ? "20" : "1" });
    if (append && cursor) query.set("cursor", cursor);
    more.disabled = append;
    try {
      const data = await api.request<Feed>("/api/notifications?" + query, {
        cache: "no-store",
        signal,
      });
      if (!data || signal.aborted || n !== version) return;
      bell.classList.toggle("has-unread", data.unread_count > 0);
      bell.ariaLabel = data.unread_count
        ? "Уведомления · Непрочитанных " + data.unread_count
        : "Уведомления";
      if (!full || !visible()) return;
      status.textContent = data.unread_count
        ? "Непрочитанных · " + data.unread_count
        : !data.items.length && !append
          ? "Уведомлений пока нет"
          : "";
      if (append || !known.size || !data.items.some((x) => known.has(x.id))) {
        if (!append) {
          known.clear();
          list.replaceChildren();
        }
        cursor = data.next_cursor;
      }
      const fragment = document.createDocumentFragment();
      for (const item of data.items) {
        const el = notice(item);
        known.get(item.id)?.remove();
        known.set(item.id, el);
        fragment.append(el);
      }
      if (append) list.append(fragment);
      else list.prepend(fragment);
      more.hidden = !cursor;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) void clearPush();
      if (full && visible()) status.textContent = "Не удалось загрузить уведомления.";
    } finally {
      if (n === version) more.disabled = false;
    }
  }
  async function settings() {
    push.replaceChildren();
    if (!user) return;
    try {
      const cfg = await pushSettings(user);
      if (!cfg) {
        push.append(element("small", "Push недоступны. Уведомления сохраняются здесь."));
        return;
      }
      const toggle = action("Push-уведомления", async () => {
        toggle.disabled = true;
        try {
          await cfg.toggle();
          if (authStore.getState().user?.id !== user) await clearPush();
          else await settings();
        } catch {
          toggle.disabled = false;
          status.textContent = "Проверьте разрешение на уведомления и соединение.";
        }
      });
      toggle.className = "feed-push";
      toggle.role = "switch";
      toggle.ariaChecked = String(cfg.enabled);
      toggle.dataset.tooltip = cfg.enabled ? "Отключить push" : "Включить push";
      push.append(toggle);
    } catch {
      push.append(element("small", "Не удалось проверить настройки push."));
    }
  }
  const poll = () => void refresh();
  const timer = window.setInterval(poll, 15000);
  signal.addEventListener("abort", () => clearInterval(timer));
  window.addEventListener("focus", poll, { signal });
  document.addEventListener("visibilitychange", poll, { signal });
  navigator.serviceWorker?.addEventListener(
    "message",
    (e) => {
      if (e.data?.type !== "note_reminder" || e.data.user_id !== user) return;
      poll();
      if (e.data.open && isUuid(e.data.note_id)) {
        void openNote(e.data.note_id, false);
      }
    },
    { signal }
  );
  poll();
  return () => {
    visit++;
    open();
    known.clear();
    cursor = null;
    more.hidden = true;
    more.disabled = false;
    list.replaceChildren();
    status.textContent = "Загружаем…";
    body.append(push, status, list, more);
    poll();
    void settings();
  };
}
