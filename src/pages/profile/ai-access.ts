import { api, ApiError, type ApiToken } from "@/api";

const MAX_TOKENS = 10;
const LOAD_FAILED = "Не удалось загрузить токены, попробуйте позже";
const CREATE_FAILED = "Не удалось создать токен, попробуйте позже";
const REVOKE_FAILED = "Не удалось отозвать токен, попробуйте позже";

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
});

/** Что экрану «Доступ для ИИ» нужно от модалки профиля. */
export interface AiAccessOptions {
  showToast(message: string, ok?: boolean): void;
  onUnauthorized(): void;
}

/** Экран «Доступ для ИИ» внутри модалки профиля. */
export interface AiAccess {
  /** Загружает список токенов. Вызывать, когда экран показан. */
  open(): Promise<void>;
  /** Прячет показанный токен и чистит форму. Вызывать при уходе с экрана. */
  reset(): void;
  /** Клики по кнопкам экрана. `true`, если клик обработан. */
  handleClick(target: Element): boolean;
  /** Отправка формы создания. `true`, если это её форма. */
  handleSubmit(form: HTMLFormElement): Promise<boolean>;
}

/**
 * Адрес MCP на текущем хосте: в проде https://brandnewnotes.ru/mcp.
 *
 * @returns Полный URL.
 */
function mcpUrl(): string {
  return `${window.location.origin}/mcp`;
}

/**
 * Команда, которую пользователь вставит в терминал, чтобы подключить Claude Code.
 *
 * @param token Секрет токена.
 * @returns Готовая команда.
 */
function claudeCodeCommand(token: string): string {
  return `claude mcp add --transport http bnn ${mcpUrl()} --header "Authorization: Bearer ${token}"`;
}

/**
 * Конфиг для Cursor и других клиентов, которые читают `mcpServers` из JSON.
 *
 * @param token Секрет токена.
 * @returns JSON с отступами.
 */
function jsonConfig(token: string): string {
  const config = {
    mcpServers: {
      bnn: { type: "http", url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } },
    },
  };
  return JSON.stringify(config, null, 2);
}

/**
 * Копирует текст. Если буфер обмена недоступен, выделяет текст в элементе.
 *
 * @param text Что скопировать.
 * @param source Элемент с этим текстом.
 * @returns `true`, если текст в буфере обмена.
 */
async function copyText(text: string, source: Element): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const range = document.createRange();
    range.selectNodeContents(source);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return false;
  }
}

/**
 * Строка списка. Название пишем через textContent: его вводит пользователь.
 *
 * @param token Токен из API.
 * @returns Элемент `<li>`.
 */
function tokenRow(token: ApiToken): HTMLLIElement {
  const row = document.createElement("li");
  row.className = "ai-access__item";

  const info = document.createElement("div");
  info.className = "ai-access__info";

  const name = document.createElement("p");
  name.className = "ai-access__name";
  name.textContent = token.name;

  const meta = document.createElement("p");
  meta.className = "ai-access__meta";
  const created = `Создан ${dateFormat.format(new Date(token.created_at))}`;
  const used = token.last_used_at
    ? `последний вход ${dateFormat.format(new Date(token.last_used_at))}`
    : "ещё не использовался";
  meta.textContent = `${created}, ${used}`;

  info.append(name, meta);

  const revoke = document.createElement("button");
  revoke.className = "profile__button profile__button_danger";
  revoke.type = "button";
  revoke.dataset.aiRevoke = token.id;
  revoke.textContent = "Отозвать";

  row.append(info, revoke);
  return row;
}

/**
 * Подключает экран «Доступ для ИИ».
 *
 * @param dialog Корневой элемент `[data-profile-dialog]`.
 * @param options Тост и выход при истёкшей сессии.
 * @returns Методы для profile.ts.
 */
export function createAiAccess(dialog: HTMLElement, options: AiAccessOptions): AiAccess {
  const view = dialog.querySelector<HTMLElement>("[data-profile-view='aiAccess']");
  const form = view?.querySelector<HTMLFormElement>("[data-profile-form='aiToken']");
  const error = view?.querySelector<HTMLElement>("[data-ai-error]");
  const secret = view?.querySelector<HTMLElement>("[data-ai-secret]");
  const list = view?.querySelector<HTMLUListElement>("[data-ai-list]");
  const empty = view?.querySelector<HTMLElement>("[data-ai-empty]");
  const limit = view?.querySelector<HTMLElement>("[data-ai-limit]");

  const loadError = view?.querySelector<HTMLElement>("[data-ai-load-error]");
  let shownId: string | null = null;
  let tokens: ApiToken[] = [];
  let busy = false;
  let request = 0;

  function setError(message: string): void {
    if (error) {
      error.textContent = message;
    }
  }

  function render(): void {
    list?.replaceChildren(...tokens.map(tokenRow));
    if (empty) {
      empty.hidden = tokens.length > 0;
    }
    const full = tokens.length >= MAX_TOKENS;
    if (form) {
      form.hidden = full;
    }
    if (limit) {
      limit.hidden = !full;
    }
  }

  function showSecret(token: string): void {
    const fields: [string, string][] = [
      ["[data-ai-token]", token],
      ["[data-ai-command]", claudeCodeCommand(token)],
      ["[data-ai-json]", jsonConfig(token)],
    ];
    for (const [selector, text] of fields) {
      const node = secret?.querySelector(selector);
      if (node) {
        node.textContent = text;
      }
    }
    if (secret) {
      secret.hidden = false;
    }
  }

  function clearSecret(): void {
    shownId = null;
    const selection = window.getSelection();
    if (selection?.anchorNode && secret?.contains(selection.anchorNode))
      selection.removeAllRanges();
    secret
      ?.querySelectorAll("[data-ai-token], [data-ai-command], [data-ai-json]")
      .forEach((node) => {
        node.textContent = "";
      });
    if (secret) {
      secret.hidden = true;
    }
  }

  function reset(): void {
    request += 1;
    busy = false;
    clearSecret();
    if (loadError) loadError.hidden = true;
    if (limit) limit.hidden = true;
    form?.querySelector("button")?.removeAttribute("disabled");
    form?.reset();
    setError("");
  }

  function handleError(err: unknown, fallback: string): void {
    if (err instanceof ApiError && err.status === 401) {
      options.onUnauthorized();
      return;
    }
    options.showToast(err instanceof ApiError ? err.message : fallback, false);
  }

  async function open(): Promise<void> {
    reset();
    const current = request;
    tokens = [];
    busy = true;
    if (form) form.hidden = true;
    if (empty) empty.hidden = true;
    list?.replaceChildren();
    try {
      const loaded = await api.getApiTokens();
      if (current !== request) {
        return;
      }
      tokens = loaded;
      render();
    } catch (err) {
      if (current === request) {
        if (loadError) loadError.hidden = false;
        handleError(err, LOAD_FAILED);
      }
    } finally {
      if (current === request) busy = false;
    }
  }

  async function create(target: HTMLFormElement): Promise<void> {
    if (busy || tokens.length >= MAX_TOKENS) return;
    const current = request;
    const input = target.elements.namedItem("name");
    const name = input instanceof HTMLInputElement ? input.value.trim() : "";
    // Считаем символы, а не UTF-16: так же считает бэкенд.
    const length = [...name].length;
    if (length === 0 || length > 64) {
      setError("Название от 1 до 64 символов");
      return;
    }
    setError("");

    const submit = target.querySelector<HTMLButtonElement>("[type='submit']");
    if (submit) {
      submit.disabled = true;
    }
    busy = true;
    try {
      const created = await api.createApiToken(name);
      if (current !== request) return;
      const { token, ...metadata } = created;
      target.reset();
      tokens = [{ ...metadata, last_used_at: null }, ...tokens];
      render();
      shownId = metadata.id;
      showSecret(token);
    } catch (err) {
      if (current !== request) return;
      if (err instanceof ApiError && (err.status === 400 || err.status === 409)) {
        setError(err.message);
        return;
      }
      handleError(err, CREATE_FAILED);
    } finally {
      if (current === request) {
        busy = false;
        if (submit) submit.disabled = false;
      }
    }
  }

  async function revoke(button: HTMLButtonElement, id: string): Promise<void> {
    if (busy) return;
    const current = request;
    // Первый клик просит подтверждение, второй отзывает.
    if (button.dataset.confirm !== "true") {
      button.dataset.confirm = "true";
      button.textContent = "Точно отозвать?";
      return;
    }

    busy = true;
    button.disabled = true;
    try {
      await api.revokeApiToken(id);
    } catch (err) {
      if (current !== request) return;
      // 404: токен уже отозван в другой вкладке, просто убираем строку.
      if (!(err instanceof ApiError && err.status === 404)) {
        button.disabled = false;
        handleError(err, REVOKE_FAILED);
        return;
      }
    } finally {
      if (current === request) busy = false;
    }
    if (current !== request) return;
    if (id === shownId) clearSecret();
    tokens = tokens.filter((token) => token.id !== id);
    render();
    options.showToast("Токен отозван");
  }

  function handleClick(target: Element): boolean {
    if (!view?.contains(target)) {
      return false;
    }

    if (target.closest("[data-ai-retry]")) {
      if (!busy) void open();
      return true;
    }

    const revokeButton = target.closest<HTMLButtonElement>("[data-ai-revoke]");
    if (revokeButton?.dataset.aiRevoke) {
      void revoke(revokeButton, revokeButton.dataset.aiRevoke);
      return true;
    }

    const copyButton = target.closest<HTMLElement>("[data-ai-copy]");
    if (copyButton?.dataset.aiCopy && !secret?.hidden) {
      const source = secret?.querySelector(copyButton.dataset.aiCopy);
      if (source?.textContent) {
        const current = request;
        void copyText(source.textContent, source).then((ok) => {
          if (current !== request) return;
          options.showToast(ok ? "Скопировано" : "Не удалось скопировать, текст выделен", ok);
        });
      }
      return true;
    }

    return false;
  }

  async function handleSubmit(target: HTMLFormElement): Promise<boolean> {
    if (target.dataset.profileForm !== "aiToken") {
      return false;
    }
    await create(target);
    return true;
  }

  return { open, reset, handleClick, handleSubmit };
}
