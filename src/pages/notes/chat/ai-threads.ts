import { renderMarkdown } from "./ai-message-render";
import { api, ApiError } from "@/api";
import { readChatStream, type Call, type Message } from "./ai-stream";
import { describe, needsApproval } from "./ai-tools";
import { showMascot } from "./mascot";

interface Chat {
  id: string;
  title: string;
  provider: string;
  updated_at: string;
  full_access: boolean;
}
interface Service {
  id: string;
  name: string;
  keys_url: string;
  connected: boolean;
  model?: string;
}
interface Options {
  services: () => Service[];
  settings: () => void;
  noteId: () => string | undefined;
  onWrite: (call: Call) => void;
  login: () => Promise<void>;
}
const base = "/api/ai/chats";
const path = (chat: Chat) => base + "/" + encodeURIComponent(chat.id);
function element(tag: string, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
function button(label: string, action: () => void, style = "") {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  node.className = "ai-action " + style;
  node.onclick = action;
  return node;
}
/** Подключает список диалогов и переключение между ними. */
export function mountThreads(dialog: HTMLDialogElement, options: Options) {
  const find = <T extends HTMLElement = HTMLElement>(s: string) => dialog.querySelector<T>(s)!;
  const root = find(".threads");
  const body = find(".ai-chat__body");
  const title = find("#ai-title");
  const back = find<HTMLButtonElement>("[data-back]");
  const settings = find<HTMLButtonElement>("[data-settings]");
  const bar = find(".threads__bar");
  const feed = find(".threads__feed");
  const status = find(".threads__status");
  const composer = find(".threads__composer");
  const input = find<HTMLTextAreaElement>(".threads textarea");
  const send = find<HTMLButtonElement>("[data-send]");
  const service = (id: string) => options.services().find((p) => p.id === id);
  const connected = () => options.services().filter((p) => p.connected);
  let controller: AbortController | undefined;
  let current: Chat | undefined;
  let pending: Call[] = [];
  let typing: HTMLElement | undefined;
  let draft = "";
  let redraw: number | undefined;
  function clearDraft() {
    window.clearTimeout(redraw);
    redraw = undefined;
    draft = "";
    typing?.remove();
    typing = undefined;
  }
  let running = false;
  const calls = new Map<string, { call: Call; node: HTMLElement }>();

  function hide() {
    controller?.abort();
    controller = undefined;
    root.hidden = true;
    body.hidden = false;
    current = undefined;
    calls.clear();
    pending = [];
    clearDraft();
    input.value = "";
    feed.replaceChildren();
    status.replaceChildren();
    bar.replaceChildren();
    dialog.onclick = null;
    lock(false);
  }
  function screen(heading: string, canGoBack = true) {
    hide();
    root.hidden = false;
    body.hidden = true;
    composer.hidden = true;
    title.textContent = heading;
    back.hidden = !canGoBack;
    title.focus({ preventScroll: true });
    feed.scrollTop = 0;
  }
  function lock(value: boolean, stream = false) {
    running = value;
    settings.disabled = back.disabled = value && stream;
    input.disabled = value || !!pending.length;
    send.disabled = value ? !stream : !!pending.length || !input.value.trim();
    send.classList.toggle("is-streaming", stream);
    send.setAttribute("aria-label", stream ? "Остановить ответ" : "Отправить");
    bar.inert = value;
  }
  function notice(message: string, retry?: () => void, label = "Повторить") {
    status.replaceChildren(element("span", message, "ai-error"));
    if (retry) status.append(button(label, retry));
  }
  async function run(
    task: (signal: AbortSignal) => Promise<void>,
    retry?: () => void,
    stream = false
  ) {
    if (running) return;
    const job = new AbortController();
    controller = job;
    lock(true, stream);
    status.textContent = stream ? "ИИ отвечает…" : "Загрузка…";
    try {
      await task(job.signal);
    } catch (e) {
      if (job.signal.aborted) return;
      if (e instanceof ApiError) {
        if (e.status === 401) {
          dialog.close();
          hide();
          void options.login();
          return;
        }
        if (e.status === 404 && current) {
          open("Чат больше недоступен");
          return;
        }
        if (e.code === "nothing_to_confirm" && current) {
          history(current);
          return;
        }
        if (["not_connected", "key_invalid", "request_rejected"].includes(e.code ?? "")) {
          notice(e.message, options.settings, "Подключения");
          return;
        }
        notice(e.message, e.status >= 500 || e.status === 404 ? retry : undefined);
        const url = current && service(current.provider)?.keys_url;
        if (e.code === "no_credits" && url?.startsWith("https://")) {
          const link = document.createElement("a");
          link.href = url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = "Перейти к провайдеру";
          status.append(link);
        }
      } else if (stream && current) history(current, "Связь прервалась. История обновлена.");
      else notice("Не удалось загрузить данные. Проверьте соединение.", retry);
    } finally {
      if (controller === job) {
        controller = undefined;
        lock(false);
      }
    }
  }
  function open(message = "") {
    screen("Чаты", false);
    void run(
      async (signal) => {
        const chats = await api.request<Chat[]>(base, { signal, cache: "no-store" });
        if (signal.aborted) return;
        if (!connected().length && !chats?.length) {
          hide();
          title.textContent = "Чат с ИИ";
          return;
        }
        status.textContent = message;
        bar.append(
          connected().length
            ? button("+ Новый чат", choose)
            : button("Подключить сервис", options.settings)
        );
        if (!chats?.length)
          feed.append(
            element("h3", "С чего начнём?"),
            element(
              "p",
              "Создайте чат, чтобы задать вопрос об открытой заметке или найти нужную запись."
            )
          );
        for (const chat of chats ?? []) {
          const row = element("div", "", "thread-row");
          const link = button(chat.title || "Новый чат", () => history(chat), "thread-link");
          link.append(
            element(
              "small",
              (service(chat.provider)?.name ?? chat.provider) +
                " · " +
                new Date(chat.updated_at)
                  .toLocaleString("ru-RU", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                  .replace(", ", " · ")
            )
          );
          const menu = button("", () => edit(chat), "secondary");
          menu.innerHTML =
            '<svg aria-hidden="true" width="20" height="20"><use href="/assets/icons/ui/sprite.svg?v=6#dots"/></svg>';
          menu.setAttribute("aria-label", "Переименовать или удалить чат " + chat.title);
          row.append(link, menu);
          feed.append(row);
        }
      },
      () => open()
    );
  }
  function choose() {
    const services = connected();
    if (services.length === 1) {
      create(services[0]);
      return;
    }
    screen("Выберите сервис");
    for (const item of services) feed.append(button(item.name, () => create(item), "secondary"));
  }
  function create(provider: Service) {
    void run(
      async (signal) => {
        const chat = await api.request<Chat>(base, {
          signal,
          method: "POST",
          body: JSON.stringify({ provider: provider.id }),
        });
        if (!signal.aborted && chat) history(chat);
      },
      () => create(provider)
    );
  }
  function edit(chat: Chat) {
    screen("Настройки чата");
    const field = document.createElement("input");
    field.value = chat.title;
    field.placeholder = "Название чата";
    field.setAttribute("aria-label", "Название чата");
    function save() {
      const value = field.value.trim();
      if (!value || Array.from(value).length > 100) {
        notice("Название должно содержать от 1 до 100 символов.");
        return;
      }
      void run(async (signal) => {
        await api.request(path(chat), {
          method: "PATCH",
          body: JSON.stringify({ title: value }),
          signal,
        });
        if (!signal.aborted) open();
      }, save);
    }
    field.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) save();
    };
    const card = element("section", "", "thread-edit");
    const actions = element("div", "", "thread-edit-actions");
    card.append(element("strong", "Название чата"), field, actions);
    feed.append(card);
    actions.append(
      button("Сохранить", save),
      button(
        "Удалить чат",
        () => {
          screen("Удалить чат?");
          const warning = element("section", "", "thread-edit");
          const confirmActions = element("div", "", "thread-edit-actions");
          feed.append(warning);
          warning.append(
            element("h3", chat.title || "Новый чат"),
            element("p", "Все сообщения будут удалены без возможности восстановления."),
            confirmActions
          );
          confirmActions.append(
            button(
              "Удалить",
              () => {
                void run(async (signal) => {
                  await api.request(path(chat), { method: "DELETE", signal });
                  if (!signal.aborted) open();
                });
              },
              "danger"
            ),
            button("Отмена", () => edit(chat), "secondary")
          );
        },
        "danger"
      )
    );
    field.focus();
  }
  function toolbar(chat: Chat) {
    const menu = document.createElement("details");
    menu.className = "thread-access";
    const summary = element("summary", chat.full_access ? "Полный доступ" : "С подтверждением");
    menu.classList.toggle("enabled", chat.full_access);
    const panel = element("div");
    const access = button(
      chat.full_access ? "Отключить полный доступ" : "Включить полный доступ",
      () => {
        menu.open = false;
        if (chat.full_access) update(false);
        else {
          status.replaceChildren(
            element("span", "ИИ сможет менять заметки без вашего подтверждения."),
            button("Включить", () => update(true)),
            button(
              "Отмена",
              () => {
                status.replaceChildren();
              },
              "secondary"
            )
          );
        }
      },
      "secondary"
    );
    function update(enabled: boolean) {
      void run(async (signal) => {
        const saved = await api.request<Chat>(path(chat) + "/full-access", {
          signal,
          method: "PUT",
          body: JSON.stringify({ enabled }),
        });
        if (!signal.aborted && saved) {
          chat.full_access = saved.full_access;
          status.replaceChildren();
          toolbar(chat);
        }
      });
    }

    access.disabled = !!pending.length || !service(chat.provider)?.connected;

    panel.append(
      element(
        "small",
        chat.full_access
          ? "ИИ может изменять заметки без подтверждения."
          : "ИИ запросит разрешение перед изменениями."
      ),
      access
    );
    menu.append(summary, panel);
    const provider = service(chat.provider);
    const model = element("small", provider?.model || provider?.name || chat.provider);
    model.dataset.tooltip = provider?.name ?? chat.provider;
    bar.replaceChildren(model, menu);
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && menu.open) {
        event.preventDefault();
        menu.open = false;
        summary.focus();
      }
    });
    menu.addEventListener("focusout", (event) => {
      if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget))
        menu.open = false;
    });
    dialog.onclick = (event) => {
      if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
  }
  function message(m: Message, live = false) {
    if (m.role === "tool") {
      const entry = calls.get(m.tool_call_id ?? "");
      if (entry) {
        const rejected = m.content.startsWith("Пользователь отклонил");
        const failed =
          m.content.startsWith("Ошибка:") || m.content.startsWith("Такого инструмента нет");
        entry.node.textContent += rejected
          ? " · отклонено"
          : failed
            ? " · " + m.content
            : " · готово";
        if (failed) entry.node.classList.add("ai-error");
        calls.delete(entry.call.id);
        if (live && !failed && !rejected && needsApproval(entry.call)) options.onWrite(entry.call);
      }
      return;
    }
    if (m.role === "assistant") {
      clearDraft();
    }
    if (m.content.trim()) {
      const bubble = element("div", "", "bubble " + m.role);
      bubble.append(m.role === "assistant" ? renderMarkdown(m.content, m.blocks, true) : m.content);
      feed.append(bubble);
    }
    for (const call of m.tool_calls ?? []) {
      const node = element("small", describe(call).split("\n")[0], "tool");
      calls.set(call.id, { call, node });
      feed.append(node);
    }
  }
  function finish(chat: Chat, info = "") {
    status.textContent = info;
    toolbar(chat);
    if (!service(chat.provider)?.connected) {
      composer.hidden = true;
      notice("Для продолжения подключите сервис.", options.settings, "Подключить");
      return;
    }
    composer.hidden = !!pending.length;
    if (pending.length) {
      const card = element("div", "", "decision");
      card.append(element("h3", "Разрешить действия?"));
      for (const call of pending) {
        card.append(
          element(
            "div",
            describe(call),
            ["update_block", "delete_block", "delete_tag"].includes(call.name) ? "ai-error" : ""
          )
        );
        if (!["create_note", "add_blocks", "update_block"].includes(call.name)) continue;
        try {
          const markdown = JSON.parse(call.arguments)?.markdown;
          if (typeof markdown !== "string" || !markdown.trim()) continue;
          const details = document.createElement("details");
          details.className = "action-preview";
          details.open = markdown.length < 800;
          const summary = element("summary", "Предпросмотр");
          const ns = "http://www.w3.org/2000/svg";
          const chevron = document.createElementNS(ns, "svg");
          chevron.setAttribute("viewBox", "0 0 24 24");
          chevron.setAttribute("aria-hidden", "true");
          const path = document.createElementNS(ns, "path");
          path.setAttribute("d", "M6 9.5 10.6 14a2 2 0 0 0 2.8 0L18 9.5");
          chevron.append(path);
          summary.append(chevron);
          details.append(summary, renderMarkdown(markdown));
          card.append(details);
        } catch {
          /* describe already displays malformed arguments as plain text. */
        }
      }
      card.append(
        button("Разрешить", () => post(chat, { approve: true })),
        button("Отклонить", () => post(chat, { approve: false }), "secondary")
      );
      feed.append(card);
    }
  }
  function history(chat: Chat, info = "") {
    screen(chat.title || "Новый чат");
    current = chat;
    void run(
      async (signal) => {
        const messages =
          (await api.request<Message[]>(path(chat) + "/messages", { signal, cache: "no-store" })) ??
          [];
        if (signal.aborted) return;
        for (const m of messages) message(m);
        const last = messages[messages.length - 1];
        const waiting =
          last?.role === "assistant" ? (last.tool_calls?.filter((c) => calls.has(c.id)) ?? []) : [];
        if (!chat.full_access && waiting.some(needsApproval)) pending = waiting;
        if (!messages.length) {
          const empty = element(
            "p",
            "Задайте вопрос или попросите ИИ найти что-нибудь в заметках.",
            "thread-empty"
          );
          showMascot(empty, "chat");
          feed.append(empty);
        }
        finish(chat, info);
        resize();
        feed.scrollTop = feed.scrollHeight;
      },
      () => history(chat)
    );
  }
  function post(chat: Chat, payload: { approve: boolean } | { content: string; note_id?: string }) {
    if (running) return;
    const follow = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 70;
    const card = feed.querySelector<HTMLElement>(".decision");
    if (card) {
      card.inert = true;
      composer.hidden = false;
    }
    void run(
      async (signal) => {
        let failure: ApiError | undefined;
        try {
          const response = await api.chatStream(chat.id, payload, signal);
          if (signal.aborted) return;
          card?.remove();
          pending = [];
          feed.querySelector(".thread-empty")?.remove();
          await readChatStream(response, ({ event, data }) => {
            if (signal.aborted) return;
            const stick = follow();
            if (event === "message") {
              if (data.role === "user") {
                input.value = "";
                resize();
              }
              message(data, true);
            } else if (event === "delta") {
              if (!typing) {
                typing = element("div", "", "bubble assistant");
                feed.append(typing);
              }
              draft += data.text;
              if (redraw === undefined)
                redraw = window.setTimeout(() => {
                  redraw = undefined;
                  if (signal.aborted || !typing) return;
                  const scroll = follow();
                  typing.replaceChildren(renderMarkdown(draft));
                  if (scroll) feed.scrollTop = feed.scrollHeight;
                }, 65);
            } else if (event === "confirm") pending = data.calls;
            else if (event === "error")
              failure = new ApiError(
                data.message,
                ["timeout", "internal", "provider_down"].includes(data.error) ? 502 : 400,
                data.error
              );
            if (stick || (event === "message" && data.role === "user"))
              feed.scrollTop = feed.scrollHeight;
          });
          if (signal.aborted) return;
          if (failure) throw failure;
          const stick = follow();
          finish(chat);
          if (stick || pending.length) feed.scrollTop = feed.scrollHeight;
          if (!chat.title) {
            void api
              .request<Chat[]>(base, { signal, cache: "no-store" })
              .then((chats) => {
                const name = chats?.find((c) => c.id === chat.id)?.title;
                if (name && current === chat) {
                  chat.title = name;
                  title.textContent = name;
                }
              })
              .catch(() => undefined);
          }
        } finally {
          if (!signal.aborted) {
            if (card && card.isConnected) {
              card.inert = false;
              composer.hidden = true;
            }
            clearDraft();
          }
        }
      },
      () => post(chat, payload),
      true
    );
  }
  function resize() {
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
    if (!running) send.disabled = !input.value.trim();
  }
  input.oninput = resize;
  send.onclick = () => {
    if (!current) return;
    if (running) {
      history(current, "Ответ остановлен");
      return;
    }
    const content = input.value.trim();
    if (!content || pending.length) return;
    if (Array.from(content).length > 8000) {
      notice("В сообщении может быть до 8000 символов.");
      return;
    }
    post(current, { content, note_id: options.noteId() });
  };
  input.onkeydown = (e) => {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing &&
      !matchMedia("(pointer: coarse)").matches
    ) {
      e.preventDefault();
      if (!running) send.click();
    }
  };
  return { open, hide, active: () => !root.hidden };
}
