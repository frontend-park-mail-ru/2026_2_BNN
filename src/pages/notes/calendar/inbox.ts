import { MINUTE, type CalendarSync } from "./calendar-sync";
import type { NotificationDeletion } from "./notification-delete";
import { loadNote } from "@/flux/notes/note-actions";
import { api } from "@/api";
import { authStore } from "@/flux/auth/auth-store";
import { navigate } from "@/router";
import { pushSettings, clearPush, disablePush } from "@/services/notifications/calendar-push";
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
/** Подключает список входящих уведомлений. */
export function mountInbox(
  page: HTMLElement,
  signal: AbortSignal,
  body: HTMLElement,
  open: () => void,
  visible: () => boolean,
  close: () => void,
  sync: CalendarSync,
  deletion: NotificationDeletion
) {
  const user = authStore.getState().user?.id;
  const bell = page.querySelector<HTMLElement>("[data-bell]")!;
  const list = element("div", "", "feed-list"),
    status = element("small"),
    push = element("div");
  status.role = "status";
  let cursor: string | null = null;
  let loading = false,
    queued = false,
    fullAt = 0,
    revision = 0,
    replaceFeed = false;
  let fullStatus = "",
    lastCount = 0;
  const task = sync.task(() => void refresh());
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
      if (deletion.pending(item.id)) return;
      button.disabled = true;
      try {
        if (!item.read_at) {
          await api.request("/api/notifications/" + encodeURIComponent(item.id) + "/read", {
            method: "POST",
          });
          item.read_at = new Date().toISOString();
          if (known.get(item.id) === row && !deletion.pending(item.id)) {
            const updated = notice(item);
            row.replaceWith(updated);
            known.set(item.id, updated);
          }
          fullAt = 0;
          task.request();
        }
        if (
          visible() &&
          !signal.aborted &&
          known.has(item.id) &&
          !deletion.pending(item.id) &&
          item.note_available &&
          isUuid(item.note_id)
        ) {
          await openNote(item.note_id, true);
        }
      } catch (error) {
        sync.checkSession(error);
        if (row.isConnected && !deletion.pending(item.id))
          status.textContent = "Не удалось отметить уведомление прочитанным.";
      } finally {
        button.disabled = false;
      }
    }
    const row = element("div", "", "feed-row");
    const remove = action(
      "×",
      () => void deletion.remove(item.id, remove, status),
      "notification-delete"
    );
    remove.ariaLabel =
      "Удалить уведомление о заметке «" + (item.note_title || "Без названия") + "»";
    remove.dataset.tooltip = "Удалить уведомление";
    row.append(button, remove);
    return row;
  }
  function updateEmptyState() {
    if (!known.size && !cursor && !lastCount) {
      status.textContent = fullStatus = "Уведомлений пока нет";
    }
  }
  const more = action("Показать ещё", () => void refresh(true));
  function notificationChanged(id: string, missing: boolean) {
    revision++;
    fullAt = 0;
    replaceFeed ||= missing;
    if (!missing) {
      known.get(id)?.remove();
      known.delete(id);
      updateEmptyState();
    }
    task.request();
  }
  async function refresh(append = false) {
    if (!sync.active() || document.hidden || !navigator.onLine) return;
    if (loading) {
      queued = true;
      return;
    }
    task.pause();
    loading = true;
    const requestRevision = revision;
    append &&= !replaceFeed;
    const full = visible() || replaceFeed;
    more.disabled = true;
    const query = new URLSearchParams({ limit: full ? "20" : "1" });
    if (append && cursor) query.set("cursor", cursor);

    try {
      const data = await api.request<Feed>("/api/notifications?" + query, {
        cache: "no-store",
        signal,
      });
      if (!sync.active() || requestRevision !== revision) return;
      if (!data) throw Error();
      task.success(MINUTE);
      if (!full && data.unread_count !== lastCount) fullAt = 0;
      lastCount = data.unread_count;
      bell.classList.toggle("has-unread", data.unread_count > 0);
      bell.ariaLabel = data.unread_count
        ? "Уведомления · Непрочитанных " + data.unread_count
        : "Уведомления";
      if (!full || (!visible() && !replaceFeed)) return;
      if (visible() && !push.childElementCount) void settings();
      if (!append) fullAt = Date.now();
      status.textContent = fullStatus = data.unread_count
        ? "Непрочитанных · " + data.unread_count
        : "";
      if (append || replaceFeed || !known.size || !data.items.some((x) => known.has(x.id))) {
        if (!append) {
          replaceFeed = false;
          for (const id of known.keys()) {
            if (!deletion.pending(id) || !data.items.some((item) => item.id === id))
              known.delete(id);
          }
          list.replaceChildren();
        }
        cursor = data.next_cursor;
      }
      const fragment = document.createDocumentFragment();
      for (const item of data.items) {
        const previous = known.get(item.id);
        const el = previous && deletion.pending(item.id) ? previous : notice(item);
        previous?.remove();
        known.set(item.id, el);
        fragment.append(el);
      }
      if (append) list.append(fragment);
      else list.prepend(fragment);
      more.hidden = !cursor;
      updateEmptyState();
    } catch (e) {
      if (requestRevision !== revision) return;
      queued = false;
      task.failure(e);
      if (full && visible())
        status.textContent = sync.active()
          ? "Не удалось загрузить уведомления. Повторим позже."
          : "Сессия истекла. Войдите снова.";
    } finally {
      loading = false;
      more.disabled = false;
      if (queued) {
        queued = false;
        task.request();
      }
    }
  }
  let checking = false,
    checkedAt = 0;
  let config: Awaited<ReturnType<typeof pushSettings>>;
  const toggle = action("Push-уведомления", togglePush, "feed-push");
  toggle.role = "switch";

  function showPush(enabled: boolean) {
    toggle.ariaChecked = String(enabled);
    toggle.dataset.tooltip = enabled ? "Отключить push" : "Включить push";
  }

  async function togglePush() {
    if (!config || checking || !sync.active()) return;
    const previous = config;
    checking = true;
    toggle.disabled = true;
    toggle.ariaBusy = "true";
    showPush(!previous.enabled);
    toggle.setAttribute(
      "aria-label",
      previous.enabled ? "Отключаем уведомления" : "Включаем уведомления"
    );
    try {
      await previous.toggle();
      if (authStore.getState().user?.id !== user) {
        await clearPush();
        return;
      }
      if (signal.aborted) return;
      status.textContent = fullStatus;
      checkedAt = Date.now();
      if (previous.enabled) {
        // После отписки старый объект PushSubscription уже нельзя использовать.
        config = undefined;
        checkedAt = 0;
      } else {
        config = { enabled: true, toggle: disablePush };
      }
    } catch (e) {
      sync.checkSession(e);
      showPush(previous.enabled);
      status.textContent = "Проверьте разрешение на уведомления и соединение.";
      checkedAt = 0;
    } finally {
      checking = false;
      toggle.removeAttribute("aria-label");
      toggle.ariaBusy = "false";
      toggle.disabled = false;
    }
    if (!config) await settings();
  }

  async function settings() {
    if (checking || !user || !sync.active() || !navigator.onLine || Date.now() - checkedAt < MINUTE)
      return;
    checking = true;
    toggle.disabled = true;
    try {
      const cfg = await pushSettings(user);
      if (!sync.active() || signal.aborted) return;
      checkedAt = Date.now();
      config = cfg;
      if (!cfg) {
        push.replaceChildren(element("small", "Push недоступны. Уведомления сохраняются здесь."));
        return;
      }
      showPush(cfg.enabled);
      if (toggle.parentElement !== push) push.replaceChildren(toggle);
    } catch (e) {
      sync.checkSession(e);
      if (!config) push.replaceChildren(element("small", "Не удалось проверить настройки push."));
    } finally {
      toggle.disabled = false;
      checking = false;
    }
  }
  navigator.serviceWorker?.addEventListener(
    "message",
    (e) => {
      if (e.data?.type !== "note_reminder" || e.data.user_id !== user) return;
      fullAt = 0;
      task.request();
      if (e.data.open && isUuid(e.data.note_id)) {
        void openNote(e.data.note_id, false);
      }
    },
    { signal }
  );
  task.request();
  function show() {
    visit++;
    open();
    more.hidden = !cursor;
    body.append(push, status, list, more);
    if (!sync.active()) {
      status.textContent = "Сессия истекла. Войдите снова.";
      return;
    }
    if (!navigator.onLine) {
      status.textContent = "Нет подключения к сети.";
      task.request();
      return;
    }
    if (Date.now() - fullAt >= MINUTE) {
      status.textContent = "Загружаем…";
      task.request();
    } else status.textContent = fullStatus;
    void settings();
  }
  return { show, notificationChanged };
}
