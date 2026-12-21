import { api, ApiError, type ApiToken } from "@/api";

const url = import.meta.env.VITE_MCP_URL || "https://brandnewnotes.ru/mcp";
const fmt = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long" });
const relative = new Intl.RelativeTimeFormat("ru", { numeric: "auto" });
const remaining = (t: ApiToken) => Date.parse(t.expires_at) - Date.now();
function lastUsed(value: string | null) {
  if (!value) return "Ещё не использовался";
  const m = Math.floor((Date.now() - Date.parse(value)) / 60000);
  return (
    "Использовался " +
    (m < 1
      ? "только что"
      : m < 60
        ? relative.format(-m, "minute")
        : m < 1440
          ? relative.format(-Math.floor(m / 60), "hour")
          : relative.format(-Math.floor(m / 1440), "day"))
  );
}
function guide(index: number, token: string) {
  const server = { type: "http", url, headers: { Authorization: "Bearer " + token } };
  switch (index) {
    case 0:
      return [
        "Выполните команду в личном терминале. Она может остаться в истории команд.",
        "claude mcp add --transport http bnn " +
          url +
          ' --header "Authorization: Bearer ' +
          token +
          '"',
      ];
    case 1:
      return [
        "В настройках Claude откройте Connectors → Add custom connector. Если доступен API key, выберите Authorization: Bearer и вставьте токен. Подключение только через OAuth не поддерживается.",
        url,
      ];
    case 2:
      return [
        "В VS Code через MCP: Open User Configuration добавьте сервер и параметр inputs. При подключении введите токен.",
        JSON.stringify(
          {
            inputs: [
              { type: "promptString", id: "bnn-token", description: "Токен BNN", password: true },
            ],
            servers: {
              bnn: { ...server, headers: { Authorization: "Bearer ${input:bnn-token}" } },
            },
          },
          null,
          2
        ),
      ];
    case 3:
      return [
        "Добавьте сервер в личный файл ~/.cursor/mcp.json. Если уже есть другие серверы, сохраните их.",
        JSON.stringify({ mcpServers: { bnn: server } }, null, 2),
      ];
    default:
      return [
        "Выберите HTTP и задайте заголовок Authorization. Клиенты только с OAuth не поддерживаются.",
        url + "\nAuthorization: Bearer " + token,
      ];
  }
}
function tokenRow(t: ApiToken) {
  const row = document.createElement("li");
  row.className = "ai-access__item";
  const left = remaining(t);
  row.dataset.state = left <= 0 ? "expired" : left < 7 * 86400000 ? "soon" : "active";
  const info = document.createElement("div");
  info.className = "ai-access__info";
  const name = document.createElement("p");
  name.className = "ai-access__name";
  name.textContent = t.name;
  const badge = document.createElement("span");
  badge.className = "ai-access__badge";
  badge.textContent = left <= 0 ? "Истёк" : left < 7 * 86400000 ? "Скоро истечёт" : "Активен";
  const meta = document.createElement("p");
  meta.className = "ai-access__meta";
  meta.textContent =
    (left <= 0 ? "Истёк " : "Действует до ") +
    fmt.format(new Date(t.expires_at)) +
    "\n" +
    lastUsed(t.last_used_at);
  meta.dataset.tooltip =
    "Создан " +
    fmt.format(new Date(t.created_at)) +
    ". Данные об использовании могут отставать на 10 минут.";
  info.append(name, badge, meta);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "profile__button profile__button_danger";
  button.dataset.aiRevoke = t.id;
  button.textContent = left <= 0 ? "Удалить" : "Отозвать";
  row.append(info, button);
  return row;
}
export interface AiAccessOptions {
  showToast(message: string, ok?: boolean): void;
  onUnauthorized(): void;
}
/** Управляет выпуском, показом и отзывом токенов доступа к ИИ. */
export function createAiAccess(dialog: HTMLElement, options: AiAccessOptions) {
  const view = dialog.querySelector<HTMLElement>(".ai-access")!;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) =>
    view.querySelector<T>(selector)!;
  const form = get<HTMLFormElement>("form");
  const submit = get<HTMLButtonElement>("[type=submit]");
  const secret = get("[data-ai-secret]");
  const token = get("[data-ai-token]");
  const command = get("[data-ai-command]");
  const confirm = get<HTMLDialogElement>("[data-revoke-dialog]");
  const days = get<HTMLDetailsElement>("[data-days]");
  let tokens: ApiToken[] = [];
  let duration = 90,
    request = 0,
    busy = false;
  let pending: ApiToken | undefined;
  let timer: number | undefined;
  function selectDays(n: number) {
    duration = n;
    days.open = false;
    for (const btn of days.querySelectorAll<HTMLButtonElement>("button")) {
      const selected = Number(btn.dataset.daysValue) === n;
      btn.setAttribute("aria-pressed", String(selected));
      if (selected) get("[data-days] strong").textContent = btn.textContent;
    }
  }
  function render() {
    const count = tokens.filter((t) => remaining(t) > 0).length;
    get("[data-count]").textContent = count + " / 10";
    form.hidden = count >= 10;
    get("[data-ai-limit]").hidden = count < 10;
    get("[data-ai-empty]").hidden = !!tokens.length;
    const list = get("[data-ai-list]");
    const focused = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.aiRevoke
      : null;
    list.replaceChildren(...tokens.map(tokenRow));
    if (focused)
      list.querySelectorAll("button").forEach((b) => {
        if (b.dataset.aiRevoke === focused) b.focus({ preventScroll: true });
      });
  }
  function client(i: number) {
    const [help, text] = guide(i, token.textContent || "YOUR_TOKEN");
    get("[data-help]").textContent = help;
    command.textContent = text;
    view
      .querySelectorAll<HTMLElement>("[data-client]")
      .forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.client) === i)));
  }
  function showGuide(value = "", expires = "") {
    token.textContent = value;
    get("[data-issued]").hidden = !value;
    get("[data-expiry]").textContent = value ? "Действует до " + fmt.format(new Date(expires)) : "";
    get("[data-ai-home]").hidden = true;
    secret.hidden = false;
    const title = get("[data-ai-secret] h3");
    title.textContent = value ? "Токен создан" : "Как подключить MCP";
    client(0);
    view.scrollTop = 0;
    title.focus({ preventScroll: true });
  }
  function hideGuide() {
    const selection = window.getSelection();
    if (selection?.anchorNode && secret.contains(selection.anchorNode)) selection.removeAllRanges();
    token.textContent = command.textContent = "";
    secret.hidden = true;
    get("[data-ai-home]").hidden = false;
    view.scrollTop = 0;
  }
  function reset() {
    request++;
    clearInterval(timer);
    confirm.close();
    pending = undefined;
    hideGuide();
    form.reset();
    selectDays(90);
    busy = submit.disabled = false;
    get("[data-ai-error]").textContent = "";
    get("[data-ai-load-error]").hidden = true;
  }
  function fail(e: unknown) {
    if (e instanceof ApiError && e.status === 401) options.onUnauthorized();
    else
      options.showToast(
        e instanceof ApiError ? e.message : "Не удалось связаться с сервером",
        false
      );
  }
  async function open() {
    reset();
    const current = request;
    busy = true;
    form.hidden = get("[data-ai-limit]").hidden = get("[data-ai-empty]").hidden = true;
    get("[data-count]").textContent = "Загрузка…";
    get("[data-ai-list]").replaceChildren();
    try {
      const loaded = await api.getApiTokens();
      if (current !== request) return;
      tokens = loaded;
      render();
      timer = window.setInterval(render, 60000);
    } catch (e) {
      if (current !== request) return;
      get("[data-count]").textContent = "";
      get("[data-ai-load-error]").hidden = false;
      fail(e);
    } finally {
      if (current === request) busy = false;
    }
  }
  async function handleSubmit(target: HTMLFormElement) {
    if (target !== form || busy || form.hidden || !secret.hidden) return;
    const name = get<HTMLInputElement>("input[name=name]").value.trim();
    const error = get("[data-ai-error]");
    if (!name || [...name].length > 64) {
      error.textContent = "Название от 1 до 64 символов";
      return;
    }
    const current = request;
    busy = submit.disabled = true;
    error.textContent = "";
    try {
      const { token: value, ...meta } = await api.createApiToken(name, duration);
      if (request !== current) return;
      tokens.unshift({ ...meta, last_used_at: null });
      form.reset();
      selectDays(90);
      render();
      showGuide(value, meta.expires_at);
    } catch (e) {
      if (request !== current) return;
      if (e instanceof ApiError && [400, 409].includes(e.status)) error.textContent = e.message;
      else fail(e);
    } finally {
      if (current === request) busy = submit.disabled = false;
    }
  }
  async function revoke(t: ApiToken) {
    const current = request;
    busy = true;
    confirm.close();
    try {
      await api.revokeApiToken(t.id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        if (current === request) fail(e);
        return;
      }
    } finally {
      if (current === request) busy = false;
    }
    if (current !== request) return;
    tokens = tokens.filter((x) => x.id !== t.id);
    render();
    options.showToast(remaining(t) <= 0 ? "Токен удалён" : "Токен отозван");
  }
  async function copy(source: HTMLElement) {
    const current = request;
    try {
      await navigator.clipboard.writeText(source.textContent);
      if (current === request) options.showToast("Скопировано");
    } catch {
      if (current !== request || secret.hidden) return;
      const range = document.createRange();
      range.selectNodeContents(source);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      options.showToast("Текст выделен. Скопируйте его вручную.", false);
    }
  }
  function handleClick(target: Element) {
    if (!view.contains(target)) return false;
    const b = target.closest("button");
    if (!b) return false;
    const d = b.dataset;
    if (d.aiCopy && !secret.hidden) void copy(get(d.aiCopy));
    else if (d.client) client(Number(d.client));
    else if (d.daysValue) {
      selectDays(Number(d.daysValue));
      get("summary").focus();
    } else if (b.matches("[data-done]")) {
      hideGuide();
      get("[data-guide]").focus();
    } else if (b.matches("[data-dismiss]")) confirm.close();
    else if (!busy) {
      if (b.matches("[data-guide]")) showGuide();
      else if (b.matches("[data-ai-retry]")) void open();
      else if (b.matches("[data-confirm]") && pending && confirm.open) void revoke(pending);
      else if (d.aiRevoke) {
        pending = tokens.find((t) => t.id === d.aiRevoke);
        if (pending) {
          const action = remaining(pending) <= 0 ? "Удалить" : "Отозвать";
          get("#revoke-title").textContent = action + " токен «" + pending.name + "»?";
          get("[data-revoke-info]").textContent =
            remaining(pending) <= 0
              ? "Срок действия уже истёк. Токен исчезнет из списка."
              : "Клиенты с этим токеном сразу потеряют доступ к заметкам.";
          get("[data-confirm]").textContent = action;
          confirm.showModal();
        }
      }
    }
    return true;
  }
  return { open, reset, handleSubmit, handleClick };
}
