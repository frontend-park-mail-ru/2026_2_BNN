import { calendarSync, MINUTE } from "./calendar-sync";
import { createNote } from "@/flux/notes/note-actions";
import { TITLE_MAX_LENGTH } from "../editor/constants";
import { getNote } from "../selectors";
import { element, action } from "./calendar-ui";
import { api, ApiError } from "@/api";
import { navigate } from "@/router";
import { isUuid } from "@/utils/uuid";
import { mountInbox } from "./inbox";
import { notificationDeletion } from "./notification-delete";

interface Entry {
  note_id: string;
  note_title: string;
  scheduled_at: string;
  remind_before_minutes: number[] | number | null;
  scheduled_reminders?: { offset_minutes: number; remind_at: string; reminded_at: string | null }[];
}
interface Reminder {
  id: string;
  created_at: string;
  read_at: string | null;
}
interface Schedule {
  event: Entry | null;
  reminders: Reminder[];
}
function offsets(item: Entry) {
  const value = item.remind_before_minutes;
  return Array.isArray(value) ? value : value === null ? [] : [value];
}
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
function decorateEvent(button: HTMLButtonElement, item: Entry) {
  const start = time(new Date(item.scheduled_at));
  const title = item.note_title || "Без названия";
  button.classList.add("plan-event");
  button.dataset.tooltip = start + " " + title;
  button.append(element("time", start));
  const note = getNote(item.note_id);
  if (note?.iconUrl) {
    const img = element("img");
    img.alt = "";
    img.src = note.iconUrl;
    img.draggable = false;
    img.className = note.iconPresetId ? "plan-preset" : "";
    button.append(img);
  }
  button.append(element("span", title, "plan-event-title"));
}
const dayKey = (d: Date) =>
  [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
const time = (d: Date) => d.toTimeString().slice(0, 5);
const path = (id: string) => "/api/notes/" + id + "/schedule";
/** Подключает календарь к странице заметок. */
export function mountCalendar(page: HTMLElement, signal: AbortSignal) {
  const popup = element("dialog", "", "planner");
  popup.setAttribute("aria-labelledby", "planner-heading");
  const title = element("h2");
  title.id = "planner-heading";
  const bar = element("header");
  const close = action("×", () => popup.close());
  close.ariaLabel = "Закрыть";
  bar.append(title, close);
  const scroll = element("div", "", "planner-scroll");
  const body = element("div", "", "planner-body");
  const error = element("div", "", "planner-error");
  error.role = "alert";
  scroll.append(body, error);
  popup.append(bar, scroll);
  page.append(popup);
  let generation = 0,
    revision = 0,
    current = "",
    busy = false;
  let entry: Entry | null = null;
  const syncState = calendarSync(signal);
  const pending = new Map<string, Promise<Schedule>>();
  let historyVersion = 0;
  let updateHistory: ((id: string, missing: boolean) => void) | undefined;
  const deletion = notificationDeletion(signal, syncState, (id, missing) => {
    historyVersion++;
    // A schedule request started before the deletion may still contain this reminder.
    pending.clear();
    inbox.notificationChanged(id, missing);
    updateHistory?.(id, missing);
  });
  const scheduleTask = syncState.task(() => {
    if (!current) return;
    if (busy) {
      scheduleTask.success(MINUTE);
      return;
    }
    void load(current).catch(() => {
      /* The retry is scheduled by load. */
    });
  });
  popup.onclick = (e) => {
    if (
      e.target === popup &&
      (e.clientX < popup.getBoundingClientRect().left ||
        e.clientX > popup.getBoundingClientRect().right ||
        e.clientY < popup.getBoundingClientRect().top ||
        e.clientY > popup.getBoundingClientRect().bottom)
    )
      popup.close();
  };
  signal.addEventListener("abort", () => popup.remove());
  popup.addEventListener("close", paint);
  function open(name: string, mode: string) {
    updateHistory = undefined;
    title.textContent = name;
    popup.dataset.mode = mode;
    if (!(popup.open && mode === "month" && body.querySelector(".plan-grid"))) {
      body.replaceChildren();
      scroll.scrollTop = 0;
    }
    error.textContent = "";
    if (!popup.open) popup.showModal();
    paint();
    return ++generation;
  }
  function fail(e: unknown) {
    syncState.checkSession(e);
    if (e instanceof ApiError && e.code === "reminder_outside_event_date") {
      error.textContent = "Все напоминания должны быть в день события.";
      return;
    }
    if (e instanceof ApiError && e.status === 400 && e.code !== "reminder_in_past") {
      error.textContent =
        e.code === "invalid_time_zone"
          ? "Проверьте часовой пояс устройства."
          : "Проверьте дату и время события и напоминаний.";
      return;
    }
    error.textContent =
      e instanceof ApiError && e.code === "reminder_in_past"
        ? "Время напоминания уже прошло. Выберите другое время или уберите напоминание."
        : e instanceof ApiError && e.status === 404
          ? "Заметка или событие больше недоступны."
          : "Не удалось обновить календарь. Попробуйте ещё раз.";
  }
  function paint() {
    const badge = page.querySelector<HTMLButtonElement>(".plan-date");
    if (badge) {
      badge.hidden = !entry;
      badge.textContent = entry
        ? new Date(entry.scheduled_at).toLocaleDateString("ru", { dateStyle: "medium" }) +
          " · " +
          time(new Date(entry.scheduled_at))
        : "";
    }
    const button = page.querySelector<HTMLButtonElement>(".icon-button[data-plan]");
    if (button) {
      button.disabled = !current;
      button.classList.toggle("icon-button_active", popup.open && popup.dataset.mode === "plan");
    }
  }
  async function load(id: string) {
    const n = id === current ? ++revision : revision;
    if (id === current) scheduleTask.pause();
    let request = pending.get(id);
    if (!request) {
      request = api
        .request<Schedule>(path(id), { signal, cache: "no-store" })
        .then((data) => {
          if (!data) throw Error();
          return data;
        })
        .finally(() => {
          if (pending.get(id) === request) pending.delete(id);
        });
      pending.set(id, request);
    }
    try {
      const value = await request;
      if (n === revision && current === id && syncState.active()) {
        entry = value.event;
        paint();
        scheduleTask.success(5 * MINUTE);
      }
      return value;
    } catch (error) {
      syncState.checkSession(error);
      if (n === revision && current === id) {
        if (error instanceof ApiError && error.status === 404) {
          entry = null;
          paint();
          scheduleTask.pause();
        } else scheduleTask.failure(error);
      }
      throw error;
    }
  }
  async function loadHistory(id: string) {
    let version: number;
    let data: Schedule;
    do {
      version = historyVersion;
      data = await load(id);
    } while (version !== historyVersion && syncState.active());
    return data;
  }
  function reminderHistory(id: string, reminders: Reminder[], view: number) {
    const history = element("section", "", "reminder-history");
    const list = element("ul");
    const status = element("small");
    status.role = "status";
    history.append(element("strong", "История напоминаний"), list, status);
    const rows = new Map<string, HTMLLIElement>();
    const visible = () =>
      view === generation && popup.open && history.isConnected && syncState.active();
    function render(items: Reminder[]) {
      for (const [id, row] of rows) {
        if (!items.some((item) => item.id === id)) {
          rows.delete(id);
          row.remove();
        }
      }
      for (const item of items) {
        if (rows.has(item.id)) continue;
        const label = new Date(item.created_at)
          .toLocaleString("ru", { dateStyle: "medium", timeStyle: "short" })
          .replace(", ", " · ");
        const row = element("li");
        const remove = action("×", () => void deletion.remove(item.id, remove, status));
        remove.ariaLabel = "Удалить уведомление от " + label;
        remove.dataset.tooltip = "Удалить уведомление";
        row.append(element("span", label), remove);
        rows.set(item.id, row);
        list.append(row);
      }
      history.hidden = !rows.size && !status.textContent;
    }
    updateHistory = (notificationId, missing) => {
      if (!visible() || !rows.has(notificationId)) return;
      if (!missing) {
        rows.get(notificationId)?.remove();
        rows.delete(notificationId);
        history.hidden = !rows.size && !status.textContent;
        return;
      }
      void loadHistory(id)
        .then((data) => {
          if (visible()) render(data.reminders ?? []);
        })
        .catch(() => {
          if (view === generation && popup.open)
            status.textContent = syncState.active()
              ? "Не удалось обновить историю напоминаний."
              : "Сессия истекла. Войдите снова.";
        });
    };
    render(reminders);
    return history;
  }
  function sync(id?: string) {
    const next = isUuid(id) ? id : "";
    if (next !== current) {
      current = next;
      entry = null;
      revision++;
      scheduleTask.success(next ? 0 : Infinity);
    }
    paint();
  }
  async function schedule(id: string | null, back?: () => void, day?: Date) {
    const n = open(day ? "Новая заметка" : "Дата и время", "plan");
    let noteId = id;
    body.textContent = "Загружаем…";
    try {
      const data = id ? await loadHistory(id) : null;
      if (n !== generation || !popup.open) return;
      const saved = data?.event ?? null;
      const initial = saved
        ? new Date(saved.scheduled_at)
        : new Date(Math.ceil((Date.now() + 3600000) / 60000) * 60000);
      const date = element("input");
      date.type = "date";
      date.value = dayKey(day ?? initial);
      const name = element("input");
      name.placeholder = "Название заметки";
      name.ariaLabel = name.placeholder;
      name.maxLength = TITLE_MAX_LENGTH;
      const clock = element("input");
      clock.type = "time";
      clock.value = time(initial);
      const notify = element("input");
      notify.type = "checkbox";
      const existing = saved ? offsets(saved) : [0];
      notify.checked =
        existing.includes(0) &&
        (!day || new Date(date.value + "T" + clock.value).getTime() > Date.now());
      const extra = element("div", "", "plan-extra");
      const add = action("+ Добавить время", () => addTime());
      function markElapsed(input: HTMLInputElement, container: HTMLElement) {
        const marker = element("span", "◷", "plan-elapsed");
        marker.dataset.tooltip = "Время напоминания прошло";
        marker.setAttribute("role", "img");
        marker.ariaLabel = marker.dataset.tooltip;
        container.append(marker);
        function update() {
          marker.hidden = !(
            date.value &&
            input.value &&
            (input !== clock || notify.checked) &&
            new Date(date.value + "T" + input.value).getTime() <= Date.now()
          );
        }
        input.addEventListener("input", update);
        date.addEventListener("input", update);
        notify.addEventListener("change", update);
        update();
      }
      function addTime(value = "") {
        const line = element("div", "", "plan-row");
        const input = element("input");
        input.type = "time";
        input.required = true;
        input.value = value;
        input.ariaLabel = "Время напоминания";
        const remove = action("×", () => line.remove());
        remove.ariaLabel = "Убрать напоминание";
        line.append(input, remove);
        markElapsed(input, line);
        extra.append(line);
        if (!value) input.focus();
      }
      for (const offset of existing)
        if (offset !== 0) addTime(time(new Date(initial.getTime() - offset * 60000)));

      const row = element("div", "", "plan-fields");
      for (const [text, input] of [
        ["Дата", date],
        ["Время", clock],
      ] as const) {
        const label = element("label", text);
        input.required = true;
        label.append(input);
        row.append(label);
      }
      const option = element("label", "", "plan-check");
      option.append(notify, "Уведомить в момент события");
      markElapsed(clock, option);
      const buttons = element("div", "", "plan-actions");
      async function save(remove: boolean) {
        if (busy) return;
        const value = date.value + "T" + clock.value;
        const d = new Date(value);
        const intervals: number[] = [];
        if (!remove) {
          if (!date.reportValidity() || !clock.reportValidity()) return;
          if (dayKey(d) + "T" + time(d) !== value) {
            error.textContent = "Такого времени нет в вашем часовом поясе.";
            return;
          }
          const times = Array.from(extra.querySelectorAll("input"));
          if (notify.checked) times.push(clock);
          for (const input of times) {
            if (!input.reportValidity()) return;
            const at = new Date(date.value + "T" + input.value);
            const offset = (d.getTime() - at.getTime()) / 60000;
            if (!Number.isInteger(offset) || time(at) !== input.value) {
              error.textContent = "Укажите существующее время в день события.";
              return;
            }
            if (intervals.includes(offset)) {
              error.textContent = "Это время уже выбрано.";
              return;
            }
            const unchanged = saved?.scheduled_reminders?.some(
              (r) => r.offset_minutes === offset && Date.parse(r.remind_at) === at.getTime()
            );
            if (at.getTime() <= Date.now() && !unchanged) {
              error.textContent = "Выберите будущее время напоминания.";
              return;
            }
            intervals.push(offset);
          }
          intervals.sort((a, b) => b - a);
        }
        busy = true;
        body.inert = true;
        error.textContent = "";
        submit.textContent = "Сохраняем…";
        try {
          if (!noteId) {
            const created = await createNote({ title: name.value.trim() || "Без названия" });
            noteId = created.id;
            name.readOnly = true;
          }
          const result = await api.request<Entry>(
            path(noteId),
            remove
              ? { method: "DELETE" }
              : {
                  method: "PUT",
                  body: JSON.stringify({
                    scheduled_at: d.toISOString(),
                    remind_before_minutes: intervals,
                    time_zone: zone(),
                  }),
                }
          );
          if (current === noteId) {
            revision++;
            scheduleTask.success(5 * MINUTE);
            entry = result;
            paint();
          }
          if (n === generation && popup.open) {
            if (day) void month(d);
            else if (back) back();
            else popup.close();
          }
        } catch (e) {
          if (n === generation) {
            fail(e);
            if (day && noteId)
              error.textContent = "Заметка создана, но дата не сохранена. " + error.textContent;
          }
        } finally {
          busy = false;
          body.inert = false;
          submit.textContent = noteId ? "Сохранить" : "Создать";
        }
      }
      if (back) buttons.append(action("Назад", back));
      if (saved) buttons.append(action("Убрать дату", () => void save(true), "plan-remove"));
      const submit = action(day ? "Создать" : "Сохранить", () => void save(false), "plan-primary");
      buttons.append(submit);
      body.replaceChildren(
        element("small", "Личное событие · " + Intl.DateTimeFormat().resolvedOptions().timeZone),
        ...(day ? [name] : []),
        row,
        element("strong", "Напоминания на всю заметку"),
        option,
        extra,
        add,
        buttons,
        ...(id ? [reminderHistory(id, data?.reminders ?? [], n)] : [])
      );
    } catch (e) {
      if (n === generation) {
        body.replaceChildren(action("Повторить", () => void schedule(id, back, day)));
        fail(e);
      }
    }
  }
  let selectedDay = new Date();
  async function month(selected = new Date()) {
    const n = open("Календарь", "month");
    const previous = body.querySelector<HTMLElement>(".plan-grid");
    if (previous) previous.inert = true;
    const y = selected.getFullYear(),
      m = selected.getMonth();
    const from = new Date(y, m, 1);
    from.setDate(1 - ((from.getDay() + 6) % 7));
    const to = new Date(from);
    to.setDate(to.getDate() + 42);
    const tools = element("div", "", "plan-tools");
    const heading = element(
      "strong",
      selected
        .toLocaleDateString("ru", { month: "long", year: "numeric" })
        .replace(/^./, (c) => c.toUpperCase())
    );
    const prev = action("‹", () => void month(new Date(y, m - 1, 1)));
    prev.ariaLabel = "Предыдущий месяц";
    const next = action("›", () => void month(new Date(y, m + 1, 1)));
    next.ariaLabel = "Следующий месяц";
    tools.append(
      prev,
      heading,
      next,
      action("Сегодня", () => void month())
    );
    const grid = element("div", "", "plan-grid"),
      agenda = element("div", "", "plan-agenda");
    if (!body.querySelector(".plan-grid")) body.replaceChildren(tools, grid, agenda);
    grid.textContent = "Загружаем…";
    try {
      const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
      const result = await api.request<{ items: Entry[] }>("/api/calendar?" + query, {
        signal,
        cache: "no-store",
      });
      if (n !== generation || !popup.open) return;
      if (!result) throw Error();
      const items = result.items;
      let drag: Entry | undefined;
      async function move(item: Entry, date: Date) {
        if (busy) return;
        const d = new Date(item.scheduled_at),
          oldTime = time(d);
        d.setFullYear(date.getFullYear(), date.getMonth(), date.getDate());
        if (time(d) !== oldTime) {
          error.textContent = "Выберите другое время из-за перехода часов.";
          return;
        }
        busy = true;
        try {
          const updated = await api.request<Entry>(path(item.note_id), {
            method: "PATCH",
            body: JSON.stringify({ scheduled_at: d.toISOString(), time_zone: zone() }),
          });
          if (current === item.note_id) {
            revision++;
            scheduleTask.success(5 * MINUTE);
            entry = updated;
            paint();
          }
          if (n === generation && popup.open && updated) {
            Object.assign(item, updated);
            items.sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
            error.textContent = "";
            draw(date);
          }
        } catch (e) {
          if (n === generation) fail(e);
        } finally {
          busy = false;
        }
      }
      const createOn = (date: Date) => void schedule(null, () => void month(date), date);
      function draw(day: Date) {
        selectedDay = day;
        grid.replaceChildren(
          ...["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((t) => element("small", t))
        );
        agenda.replaceChildren(
          element(
            "strong",
            day.toLocaleDateString("ru", { weekday: "long" }) +
              " · " +
              day.toLocaleDateString("ru", { day: "numeric", month: "long" })
          ),
          action("+ Новая заметка", () => createOn(day), "plan-create-day")
        );
        for (let i = 0; i < 42; i++) {
          const date = new Date(from);
          date.setDate(from.getDate() + i);
          const key = dayKey(date),
            active = key === dayKey(day);
          const cell = element("div", "", "plan-cell");
          cell.classList.toggle("outside", date.getMonth() !== m);
          cell.classList.toggle("today", key === dayKey(new Date()));
          cell.classList.toggle("chosen", active);
          const list = items.filter((item) => dayKey(new Date(item.scheduled_at)) === key);
          const pick = action(String(date.getDate()), () => draw(date), "plan-day");
          pick.ariaPressed = String(active);
          if (cell.classList.contains("today")) pick.setAttribute("aria-current", "date");
          pick.ariaLabel = date.toLocaleDateString("ru") + ", событий " + list.length;
          cell.onclick = (e) => {
            if (e.target === cell) draw(date);
          };
          const add = action("+", () => createOn(date), "plan-create");
          add.ariaLabel = "Создать заметку на " + date.toLocaleDateString("ru");
          cell.append(pick, add);
          grid.append(cell);
          if (list.length) cell.classList.add("filled");
          if (active && !list.length) agenda.append(element("small", "На этот день событий нет"));
          cell.ondragover = (e) => {
            if (drag) {
              e.preventDefault();
              cell.classList.add("drop");
            }
          };
          cell.ondragleave = () => cell.classList.remove("drop");
          cell.ondrop = (e) => {
            cell.classList.remove("drop");
            if (!drag) return;
            e.preventDefault();
            if (dayKey(new Date(drag.scheduled_at)) !== key) void move(drag, date);
            drag = undefined;
          };
          for (const item of list) {
            const visit = () => {
              popup.close();
              void navigate("/notes/" + item.note_id);
            };
            const chip = action("", visit, "plan-chip");
            decorateEvent(chip, item);
            chip.draggable = true;
            chip.ondragstart = (e) => {
              drag = item;
              e.dataTransfer?.setData("text/plain", item.note_id);
            };
            chip.ondragend = () => {
              drag = undefined;
              grid.querySelectorAll(".drop").forEach((el) => el.classList.remove("drop"));
            };
            cell.append(chip);
            if (active) {
              const row = element("div", "", "plan-row");
              const link = action("", visit);
              decorateEvent(link, item);
              row.append(
                link,
                action("Изменить", () => void schedule(item.note_id, () => void month(date)))
              );
              agenda.append(row);
            }
          }
        }
      }
      draw(selected);
      body.replaceChildren(tools, grid, agenda);
    } catch (e) {
      if (n === generation) {
        if (previous) previous.inert = false;
        grid.replaceChildren();
        fail(e);
      }
    }
  }
  const inbox = mountInbox(
    page,
    signal,
    body,
    () => open("Уведомления", "feed"),
    () => popup.open && popup.dataset.mode === "feed",
    () => popup.close(),
    syncState,
    deletion
  );
  page.addEventListener(
    "click",
    (e) => {
      if (!(e.target instanceof Element)) return;
      if (e.target.closest("[data-calendar]")) void month();
      if (e.target.closest("[data-plan]")) openSchedule(current);
      if (e.target.closest("[data-bell]")) inbox.show();
    },
    { signal }
  );
  async function refresh() {
    if (popup.open && popup.dataset.mode === "month" && !busy) void month(selectedDay);
    const id = current;
    if (!id) return;
    await pending.get(id)?.catch(() => undefined);
    if (!signal.aborted && id === current && !busy) await load(id);
  }
  function openSchedule(id: string) {
    if (isUuid(id)) void schedule(id);
  }
  return { sync, refresh, openSchedule };
}
