import { element, action } from "./calendar-ui";
import { api, ApiError } from "@/api";
import { navigate } from "@/router";
import { isUuid } from "@/utils/uuid";
import { mountInbox } from "./inbox";

interface Entry {
  note_id: string;
  note_title: string;
  note_icon: string;
  scheduled_at: string;
  remind_before_minutes: number | null;
}
const dayKey = (d: Date) =>
  [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
const time = (d: Date) => d.toTimeString().slice(0, 5);
const path = (id: string) => "/api/notes/" + id + "/schedule";
export function mountCalendar(page: HTMLElement, signal: AbortSignal, closeSidebar: () => void) {
  const popup = element("dialog", "", "planner");
  popup.setAttribute("aria-labelledby", "planner-heading");
  const title = element("h2");
  title.id = "planner-heading";
  const bar = element("header");
  const close = action("×", () => popup.close());
  close.ariaLabel = "Закрыть";
  bar.append(title, close);
  const body = element("div", "", "planner-body");
  const error = element("div", "", "planner-error");
  error.role = "alert";
  popup.append(bar, body, error);
  page.append(popup);
  let generation = 0,
    revision = 0,
    current = "",
    busy = false;
  let entry: Entry | null = null;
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
  function open(name: string, mode: string) {
    closeSidebar();
    title.textContent = name;
    popup.dataset.mode = mode;
    body.replaceChildren();
    error.textContent = "";
    if (!popup.open) popup.showModal();
    return ++generation;
  }
  function fail(e: unknown) {
    error.textContent =
      e instanceof ApiError && e.code === "reminder_in_past"
        ? "Выберите будущее время или отключите уведомление."
        : e instanceof ApiError && e.status === 404
          ? "Заметка или событие больше недоступны."
          : "Не удалось обновить календарь. Попробуйте ещё раз.";
  }
  function paint() {
    const badge = page.querySelector<HTMLButtonElement>(".plan-date");
    if (badge) {
      badge.hidden = !entry;
      badge.textContent = entry
        ? new Date(entry.scheduled_at).toLocaleString("ru", {
            dateStyle: "medium",
            timeStyle: "short",
          }) + (entry.remind_before_minutes === 0 ? " · Уведомление" : "")
        : "";
    }
    const button = page.querySelector<HTMLButtonElement>(".icon-button[data-plan]");
    if (button) {
      button.disabled = !current;
      button.classList.toggle("icon-button_active", !!entry);
    }
  }
  async function load(id: string) {
    const n = ++revision;
    const data = await api.request<{ event: Entry | null }>(path(id), {
      signal,
      cache: "no-store",
    });
    if (!data) throw Error();
    if (n === revision && current === id) {
      entry = data.event;
      paint();
    }
    return data.event;
  }
  function sync(id?: string) {
    const next = isUuid(id) ? id : "";
    if (next !== current) {
      current = next;
      entry = null;
      if (next) void load(next).catch(() => {});
    }
    paint();
  }
  async function schedule(id: string, back?: () => void) {
    const n = open("Дата и время", "plan");
    body.textContent = "Загружаем…";
    try {
      const saved = await load(id);
      if (n !== generation || !popup.open) return;
      const initial = saved
        ? new Date(saved.scheduled_at)
        : new Date(Math.ceil((Date.now() + 3600000) / 60000) * 60000);
      const date = element("input");
      date.type = "date";
      date.value = dayKey(initial);
      const clock = element("input");
      clock.type = "time";
      clock.value = time(initial);
      const notify = element("input");
      notify.type = "checkbox";
      notify.checked = !saved || saved.remind_before_minutes !== null;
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
      const buttons = element("div", "", "plan-actions");
      async function save(remove: boolean) {
        if (busy) return;
        const value = date.value + "T" + clock.value;
        const d = new Date(value);
        if (!remove) {
          if (!date.reportValidity() || !clock.reportValidity()) return;
          if (dayKey(d) + "T" + time(d) !== value) {
            error.textContent = "Такого времени нет в вашем часовом поясе.";
            return;
          }
          if (notify.checked && d.getTime() <= Date.now()) {
            error.textContent = "Для уведомления выберите будущее время.";
            return;
          }
        }
        busy = true;
        buttons.inert = true;
        try {
          const result = await api.request<Entry>(
            path(id),
            remove
              ? { method: "DELETE" }
              : {
                  method: "PUT",
                  body: JSON.stringify({
                    scheduled_at: d.toISOString(),
                    remind_before_minutes: notify.checked ? 0 : null,
                  }),
                }
          );
          if (current === id) {
            revision++;
            entry = result;
            paint();
          }
          if (n === generation && popup.open) {
            if (back) back();
            else popup.close();
          }
        } catch (e) {
          if (n === generation) fail(e);
        } finally {
          busy = false;
          buttons.inert = false;
        }
      }
      if (back) buttons.append(action("Назад", back));
      if (saved) buttons.append(action("Убрать дату", () => void save(true), "plan-remove"));
      buttons.append(action("Сохранить", () => void save(false), "plan-primary"));
      body.replaceChildren(
        element("small", "Личное событие · " + Intl.DateTimeFormat().resolvedOptions().timeZone),
        row,
        option,
        buttons
      );
    } catch (e) {
      if (n === generation) {
        body.replaceChildren(action("Повторить", () => void schedule(id, back)));
        fail(e);
      }
    }
  }
  async function month(selected = new Date()) {
    const n = open("Календарь", "month");
    const y = selected.getFullYear(),
      m = selected.getMonth();
    const from = new Date(y, m, 1);
    from.setDate(1 - ((from.getDay() + 6) % 7));
    const to = new Date(from);
    to.setDate(to.getDate() + 42);
    const tools = element("div", "", "plan-tools");
    const heading = element(
      "strong",
      selected.toLocaleDateString("ru", { month: "long", year: "numeric" })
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
    body.append(tools, grid, agenda);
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
            body: JSON.stringify({ scheduled_at: d.toISOString() }),
          });
          if (current === item.note_id) {
            revision++;
            entry = updated;
            paint();
          }
          if (n === generation && popup.open) void month(date);
        } catch (e) {
          if (n === generation) fail(e);
        } finally {
          busy = false;
        }
      }
      function draw(day: Date) {
        grid.replaceChildren(
          ...["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((t) => element("small", t))
        );
        agenda.replaceChildren(
          element(
            "strong",
            day.toLocaleDateString("ru", { day: "numeric", month: "long", weekday: "long" })
          )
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
          pick.ariaLabel = date.toLocaleDateString("ru") + ", событий " + list.length;
          cell.onclick = (e) => {
            if (e.target === cell) draw(date);
          };
          cell.append(pick);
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
            const label = [
              time(new Date(item.scheduled_at)),
              item.note_icon,
              item.note_title || "Без названия",
            ]
              .filter(Boolean)
              .join(" ");
            const visit = () => {
              popup.close();
              void navigate("/notes/" + item.note_id);
            };
            const chip = action(label, visit, "plan-chip");
            chip.title = label;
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
              row.append(
                action(label, visit),
                action("Изменить", () => void schedule(item.note_id, () => void month(date)))
              );
              agenda.append(row);
            }
          }
        }
      }
      draw(selected);
    } catch (e) {
      if (n === generation) {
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
    () => popup.close()
  );
  page.addEventListener(
    "click",
    (e) => {
      if (!(e.target instanceof Element)) return;
      if (e.target.closest("[data-calendar]")) void month();
      if (e.target.closest("[data-plan]") && current) void schedule(current);
      if (e.target.closest("[data-bell]")) inbox();
    },
    { signal }
  );
  window.addEventListener(
    "focus",
    () => {
      if (current && !busy) void load(current).catch(() => {});
    },
    { signal }
  );
  return { sync };
}
