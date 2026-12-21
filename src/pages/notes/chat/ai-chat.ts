import type { Call } from "./ai-stream";
import { togglePasswordVisibility } from "@/components/forms/password-toggle";
import { api, ApiError } from "@/api";
import { mountThreads } from "./ai-threads";

interface Provider {
  id: string;
  name: string;
  keys_url: string;
}

interface Connection {
  provider: string;
  model: string;
  key_hint: string;
}

type Screen = "home" | "list" | "form" | "confirm";

/** Подключает интерфейс чата и обработку ответов ассистента. */
export function mountAiChat(
  page: HTMLElement,
  signal: AbortSignal,
  login: () => Promise<void>,
  noteId: () => string | undefined,
  onWrite: (call: Call) => void
): void {
  const dialog = page.querySelector<HTMLDialogElement>(".ai-chat")!;
  const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
    dialog.querySelector<T>(selector)!;
  const home = find("[data-home]");
  const list = find("[data-list]");
  const form = find<HTMLFormElement>("form");
  const confirm = find("[data-confirm]");
  const screens = { home, list, form, confirm };
  const key = find<HTMLInputElement>("#ai-key");
  const model = find<HTMLInputElement>("#ai-model");
  const reveal = find<HTMLButtonElement>("[data-reveal]");
  const error = find("#ai-error");
  const status = find(".ai-chat__body [role=status]");
  const submit = find<HTMLButtonElement>("[type=submit]");
  const remove = find<HTMLButtonElement>("[data-remove]");
  const retry = find("[data-retry]");
  const settings = find<HTMLButtonElement>("[data-settings]");
  const title = find("#ai-title");
  const manage = find("[data-manage]");
  let providers: Provider[] = [];
  let connections: Connection[] = [];
  let selected: Provider | undefined;
  let request: AbortController | undefined;
  let current: Screen = "home";
  const threads = mountThreads(dialog, {
    login,
    noteId,
    onWrite,
    settings: renderList,
    services: () =>
      providers.map((p) => ({
        ...p,
        model: connections.find((c) => c.provider === p.id)?.model,
        connected: connections.some((c) => c.provider === p.id),
      })),
  });

  for (const area of dialog.querySelectorAll<HTMLElement>(".threads__feed,.ai-chat__body")) {
    const sync = () => {
      area.classList.toggle("fade-top", area.scrollTop > 2);
      area.classList.toggle(
        "fade-bottom",
        area.scrollHeight - area.clientHeight - area.scrollTop > 2
      );
    };
    const resize = new ResizeObserver(sync);
    resize.observe(area);
    const changes = new MutationObserver(sync);
    changes.observe(area, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden", "open"],
    });
    area.addEventListener("scroll", sync, { signal, passive: true });
    signal.addEventListener("abort", () => {
      resize.disconnect();
      changes.disconnect();
    });
  }
  function clearForm(): void {
    form.reset();
    if (key.type === "text") togglePasswordVisibility(reveal);
    reveal.ariaLabel = "Показать ключ";
    reveal.setAttribute("aria-pressed", "false");
    find<HTMLDetailsElement>("details").open = false;
  }

  function show(screen: Screen, heading: string): void {
    threads.hide();
    current = screen;
    clearForm();
    title.textContent = heading;
    for (const [name, element] of Object.entries(screens)) element.hidden = name !== screen;
    find("[data-back]").hidden = screen === "home";
    settings.hidden = screen !== "home";
    status.textContent = error.textContent = "";
    retry.hidden = true;
    find(".ai-chat__body").scrollTop = 0;
    title.focus({ preventScroll: true });
  }

  function welcome(): void {
    show("home", "Чат с ИИ");
    home.querySelector("h3")!.textContent = "Подключите нейросеть";
    home.querySelector("p")!.textContent =
      "Добавьте API-ключ своего провайдера, чтобы начать работу с ИИ в заметках.";
    manage.textContent = "Выбрать сервис";
    threads.open();
  }

  function edit(provider: Provider, connection?: Connection): void {
    selected = provider;
    show("form", provider.name);
    const link = find<HTMLAnchorElement>("form a");
    link.hidden = !/^https:\/\//i.test(provider.keys_url);
    if (!link.hidden) link.href = provider.keys_url;
    model.value = connection?.model ?? "";
    submit.textContent = connection ? "Заменить ключ" : "Подключить";
    key.focus();
  }

  function renderList(): void {
    show("list", "Подключения");
    const container = find("[data-providers]");
    container.replaceChildren();
    for (const provider of providers) {
      const connection = connections.find((c) => c.provider === provider.id);
      const card = document.createElement("article");
      const heading = document.createElement("h3");
      heading.textContent = provider.name;
      card.append(heading);
      if (connection) {
        const info = document.createElement("p");
        info.textContent = connection.model + " · ••••" + connection.key_hint.slice(-4);
        card.append(info);
      }
      const action = document.createElement("button");
      action.type = "button";
      action.className = "ai-action";
      action.textContent = connection ? "Заменить ключ" : "Подключить";
      action.onclick = () => edit(provider, connection);
      card.append(action);
      if (connection) {
        const disconnect = document.createElement("button");
        disconnect.type = "button";
        disconnect.className = "ai-action";
        disconnect.textContent = "Отключить";
        disconnect.onclick = () => {
          selected = provider;
          show("confirm", "Отключение");
          confirm.querySelector("h3")!.textContent = "Отключить " + provider.name + "?";
        };
        card.append(disconnect);
      }
      container.append(card);
    }
  }

  function busy(value: boolean): void {
    remove.textContent = value ? "Отключаем…" : "Отключить";
    submit.textContent = value
      ? "Проверяем ключ…"
      : connections.some((c) => c.provider === selected?.id)
        ? "Заменить ключ"
        : "Подключить";
    submit.disabled = remove.disabled = settings.disabled = key.disabled = model.disabled = value;
    find<HTMLButtonElement>("[data-back]").disabled = find<HTMLButtonElement>(
      "[data-cancel]"
    ).disabled = value;
    dialog.setAttribute("aria-busy", String(value));
  }

  async function run(task: (options: RequestInit) => Promise<void>): Promise<void> {
    if (request) return;
    const controller = new AbortController();
    request = controller;
    busy(true);
    error.textContent = "";
    try {
      await task({ signal: controller.signal, cache: "no-store" });
    } catch (reason) {
      if (controller.signal.aborted) return;
      const code = reason instanceof ApiError ? reason.status : 0;
      if (code === 401) {
        close();
        await login();
        return;
      }
      const messages: Record<number, string> = {
        400: "Проверьте ключ и название модели.",
        403: "Обновите страницу и попробуйте снова.",
        404: "Сервис недоступен. Обновите список подключений.",
        422: "Провайдер отклонил ключ. Проверьте его и попробуйте снова.",
        502: "Провайдер не отвечает. Попробуйте позже.",
      };
      status.textContent = "";
      error.textContent =
        messages[code] ?? "Не удалось выполнить запрос. Проверьте соединение и попробуйте снова.";
      retry.hidden = current !== "home" && code !== 404;
    } finally {
      if (request === controller) {
        request = undefined;
        busy(false);
      }
    }
  }

  function load(): void {
    show("home", "Чат с ИИ");
    home.hidden = true;
    settings.hidden = true;
    status.textContent = "Загружаем подключения…";
    void run(async (options) => {
      const [catalog, saved] = await Promise.all([
        api.request<Provider[]>("/api/ai/providers", options),
        api.request<Connection[]>("/api/ai/connections", options),
      ]);
      if (options.signal?.aborted) return;
      if (!catalog?.length || !Array.isArray(saved)) throw new Error();
      providers = catalog;
      connections = saved;
      welcome();
    });
  }

  function change(provider: Provider, deleting: boolean): void {
    void run(async (options) => {
      const result = await api.request<Connection>(
        "/api/ai/connections/" + encodeURIComponent(provider.id),
        {
          ...options,
          method: deleting ? "DELETE" : "PUT",
          body: deleting
            ? undefined
            : JSON.stringify({ api_key: key.value.trim(), model: model.value.trim() || undefined }),
        }
      );
      if (options.signal?.aborted) return;
      if (!deleting && !result) throw new Error();
      connections = connections.filter((c) => c.provider !== provider.id);
      if (result && !deleting) connections.push(result);
      renderList();
      status.textContent = provider.name + (deleting ? " отключён" : " · Подключение сохранено");
    });
  }

  function close(): void {
    threads.hide();
    request?.abort();
    request = undefined;
    busy(false);
    clearForm();
    dialog.close();
  }

  const mobile = window.matchMedia("(max-width: 800px)");
  function showChat(): void {
    if (mobile.matches) dialog.showModal();
    else dialog.show();
    fitKeyboard();
  }

  mobile.addEventListener(
    "change",
    () => {
      if (!dialog.open) return;
      dialog.close();
      showChat();
    },
    { signal }
  );

  function fitKeyboard(): void {
    if (!dialog.open) return;
    if (!mobile.matches) {
      dialog.style.removeProperty("height");
      dialog.style.removeProperty("top");
      return;
    }
    const viewport = window.visualViewport;
    const top = Math.max(
      dialog.parentElement!.getBoundingClientRect().top,
      viewport?.offsetTop ?? 0
    );
    const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight);
    dialog.style.height = Math.max(0, bottom - top) + "px";
    dialog.style.top = top + "px";
  }
  window.visualViewport?.addEventListener("resize", fitKeyboard, { signal });
  window.visualViewport?.addEventListener("scroll", fitKeyboard, { signal });
  page.querySelector("[data-ai-open]")!.addEventListener(
    "click",
    () => {
      if (dialog.open) return close();
      showChat();
      load();
    },
    { signal }
  );
  signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || mobile.matches) return;
      event.stopPropagation();
      close();
    },
    { signal }
  );
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) close();
  });
  find("[data-close]").onclick = close;
  retry.onclick = load;
  settings.onclick = manage.onclick = renderList;
  find("[data-back]").onclick = () => {
    if (threads.active()) threads.open();
    else if (current === "list") welcome();
    else renderList();
  };
  find("[data-cancel]").onclick = renderList;
  reveal.onclick = () => {
    togglePasswordVisibility(reveal);
    reveal.ariaLabel = key.type === "text" ? "Скрыть ключ" : "Показать ключ";
    reveal.setAttribute("aria-pressed", String(key.type === "text"));
  };
  remove.onclick = () => {
    if (selected) change(selected, true);
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!selected || request) return;
    const length = key.value.trim().length;
    if (length < 8 || length > 512) {
      error.textContent = "Введите API-ключ длиной от 8 до 512 символов.";
      key.focus();
      return;
    }
    change(selected, false);
  };
}
