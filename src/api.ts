import type { User } from "@/types/user";
import type { BlockInput, Note } from "@/types/note";
import type { Tag, TagInput } from "@/types/tag";
import type { Attachment } from "@/types/attachment";
import { safeResourceUrl } from "@/utils/url";
import { isUuid } from "@/utils/uuid";

/** Токен, с которым ИИ-ассистент заходит в заметки через MCP. Сам токен сервер не отдаёт. */
export interface ApiToken {
  id: string;
  name: string;
  created_at: string;
  expires_at: string;
  /** `null`, если ассистент с этим токеном ещё не заходил. */
  last_used_at: string | null;
}

/** Только что созданный токен. Поле `token` есть только в этом ответе. */
export interface CreatedApiToken {
  id: string;
  name: string;
  token: string;
  created_at: string;
  expires_at: string;
}

const DEFAULT_ERROR_MESSAGES: Record<number, string> = {
  400: "Проверьте введённые данные",
  401: "Нужно войти в аккаунт",
  404: "Ничего не найдено",
  413: "Слишком большой запрос",
};

/** Запросы, где 401 означает неверные данные входа, а не истёкшую сессию. */
const NO_REFRESH_PATHS = [
  "/api/auth/signin",
  "/api/auth/signup",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/auth/2fa/verify",
];

const SERVER_ERROR_MESSAGE = "Ошибка сервера, попробуйте позже";
const TECHNICAL_ERROR_MESSAGE = "Технические неполадки, попробуйте позже";
const CSRF_COOKIE = "bnn_csrf";
const CSRF_HEADER = "X-CSRF-Token";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Читает куку, которую бэкенд отдаёт не как HttpOnly, чтобы её можно было вернуть в заголовке.
 *
 * @param name Имя куки.
 * @returns Значение или пустая строка.
 */
function readCookie(name: string): string {
  const cookies = document.cookie ? document.cookie.split("; ") : [];
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator === -1 || cookie.slice(0, separator) !== name) {
      continue;
    }
    const value = cookie.slice(separator + 1);
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return "";
}

/**
 * Добавляет `X-CSRF-Token` из куки `bnn_csrf` к изменяющему запросу.
 * Кука читается заново при каждом вызове: после refresh она может смениться.
 *
 * @param method Метод запроса.
 * @param headers Уже собранные заголовки.
 * @returns Заголовки с CSRF-токеном для POST, PUT, PATCH и DELETE.
 */
function withCsrf(method: string, headers: Record<string, string>): Record<string, string> {
  if (!MUTATING_METHODS.has(method.toUpperCase())) {
    return headers;
  }
  const token = readCookie(CSRF_COOKIE);
  if (!token) {
    return headers;
  }
  return { ...headers, [CSRF_HEADER]: token };
}

/** Ошибка HTTP-запроса с кодом ответа сервера. */
export class ApiError extends Error {
  /** HTTP-статус ответа. */
  status: number;

  /**
   * @param message Сообщение для пользователя или лога.
   * @param status HTTP-статус ответа.
   */
  constructor(
    message: string,
    status: number,
    public readonly code?: string,
    public readonly limitBytes?: number,
    public readonly retryAfter?: number
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/**
 * Запрос не дошёл до сервера: fetch упал или service worker ответил офлайн-заглушкой 503.
 *
 * @param error Пойманная ошибка.
 * @returns `true`, если это потеря соединения, а не ответ бэкенда.
 */
export function isOfflineError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof ApiError && error.status === 503);
}

/**
 * Возвращает базовый URL API.
 * Запросы идут на текущий хост: локально Vite проксирует `/api` на бэкенд,
 * в проде API доступен на том же хосте.
 *
 * @returns Пустая строка: пути запросов относительные.
 */
function getApiUrl(): string {
  return "";
}

/**
 * Проверяет, что значение является обычным объектом.
 *
 * @param value Проверяемое значение.
 * @returns `true`, если это объект и не массив.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Подбирает сообщение об ошибке по HTTP-статусу.
 *
 * @param status HTTP-статус ответа.
 * @param messages Локальная карта сообщений конкретного запроса.
 * @returns Текст ошибки для этого статуса.
 */
function getErrorMessage(status: number, messages: Record<number, string>): string {
  return (
    messages[status] ??
    DEFAULT_ERROR_MESSAGES[status] ??
    (status >= 500 ? SERVER_ERROR_MESSAGE : null) ??
    `Ошибка запроса: ${status}`
  );
}

/**
 * HTTP-клиент приложения.
 */
export interface NoteCollaborator {
  user_id: string;
  login: string;
  avatar_url: string | null;
  role: "viewer" | "editor";
}

class Api {
  private readonly baseUrl: string;
  private refreshing: Promise<boolean> | null = null;

  /**
   * @param baseUrl Базовый URL для всех API-запросов.
   */
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  /**
   * Обновляет куку `bnn_access` по `bnn_refresh`. Параллельные запросы ждут одно обновление:
   * старый refresh после использования больше не работает.
   *
   * @returns `true`, если сессию удалось продлить.
   */
  private refreshSession(): Promise<boolean> {
    if (!this.refreshing) {
      this.refreshing = fetch(`${this.baseUrl}/api/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: withCsrf("POST", {}),
      })
        .then((response) => response.ok)
        .catch(() => false)
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  /**
   * Отправляет запрос, при необходимости обновляет сессию
   * и возвращает успешный ответ с ещё не прочитанным телом.
   */
  private async requestResponse(
    path: string,
    options: RequestInit = {},
    messages: Record<number, string> = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string> | undefined),
    };

    if (options.body && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
    }

    const method = (options.method ?? "GET").toUpperCase();

    const send = (): Promise<Response> =>
      fetch(`${this.baseUrl}${path}`, {
        ...options,
        credentials: "include",
        headers: withCsrf(method, headers),
      });

    let response = await send();

    if (response.status === 401 && !NO_REFRESH_PATHS.some((item) => path.startsWith(item))) {
      if (!options.signal?.aborted && (await this.refreshSession()) && !options.signal?.aborted) {
        response = await send();
      }
    }

    if (!response.ok) {
      const text = await response.text();
      let message = getErrorMessage(response.status, messages);
      let code: string | undefined;
      let limitBytes: number | undefined;
      let retryAfter = Number(response.headers.get("Retry-After"));

      if (text) {
        try {
          const data: unknown = JSON.parse(text);
          if (isRecord(data)) {
            if (data.message) message = String(data.message);
            if (typeof data.code === "string") code = data.code;
            else if (path.startsWith("/api/ai/") && typeof data.error === "string")
              code = data.error;
            if (!retryAfter) retryAfter = Number(data.retry_after_seconds);
            if (
              typeof data.limit_bytes === "number" &&
              Number.isSafeInteger(data.limit_bytes) &&
              data.limit_bytes >= 0
            ) {
              limitBytes = data.limit_bytes;
            }
          }
        } catch {
          message = TECHNICAL_ERROR_MESSAGE;
        }
      }

      throw new ApiError(
        message,
        response.status,
        code,
        limitBytes,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
      );
    }

    return response;
  }

  /** Оставляет тело ответа открытым для чтения SSE. */
  async chatStream(
    id: string,
    payload: { approve: boolean } | { content: string; note_id?: string },
    signal: AbortSignal
  ): Promise<Response> {
    const action = "approve" in payload ? "confirm" : "messages";
    return this.requestResponse(`/api/ai/chats/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      headers: { Accept: "text/event-stream" },
      body: JSON.stringify(payload),
      signal,
      cache: "no-store",
    });
  }

  /** Читает успешный ответ как JSON. Для пустого ответа возвращает null. */
  async request<T>(
    path: string,
    options: RequestInit = {},
    messages: Record<number, string> = {}
  ): Promise<T | null> {
    const response = await this.requestResponse(path, options, messages);

    if (response.status === 204) {
      return null;
    }

    const text = await response.text();
    if (!text) {
      return null;
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error("Сервер вернул некорректный JSON");
    }
  }

  /**
   * Регистрирует пользователя.
   *
   * @param login Логин.
   * @param password Пароль.
   * @returns Ответ сервера.
   */
  async signUp(login: string, password: string): Promise<void> {
    await this.request(
      "/api/auth/signup",
      {
        method: "POST",
        body: JSON.stringify({ login, password }),
      },
      {
        400: "Логин 3–20 символов, пароль 8–128 символов",
        409: "Такой логин уже занят",
      }
    );
  }

  /**
   * Авторизует пользователя паролем.
   *
   * @param login Логин.
   * @param password Пароль.
   * @returns Полная сессия (200) или ожидание кода 2FA (202, кука `bnn_2fa`).
   */
  async logIn(
    login: string,
    password: string
  ): Promise<{ kind: "session"; user: User } | { kind: "twoFactor" }> {
    const response = await fetch(`${this.baseUrl}/api/auth/signin`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login, password }),
    });

    if (response.status === 202) {
      return { kind: "twoFactor" };
    }

    if (!response.ok) {
      const messages: Record<number, string> = {
        401: "Неверный логин или пароль",
        403: "Этот аккаунт создан через GitHub. Войдите через GitHub",
      };
      const text = await response.text();
      let message = getErrorMessage(response.status, messages);
      if (text) {
        try {
          const data: unknown = JSON.parse(text);
          if (isRecord(data) && data.message) {
            message = String(data.message);
          }
        } catch {
          if (/oauth/i.test(text)) {
            message = messages[403];
          }
        }
      }
      throw new ApiError(message, response.status);
    }

    const text = await response.text();
    if (!text) {
      throw new ApiError("Сервер не вернул профиль", 500);
    }

    let profile: User;
    try {
      profile = JSON.parse(text) as User;
    } catch {
      throw new Error("Сервер вернул некорректный JSON");
    }

    return { kind: "session", user: profile };
  }

  /**
   * Завершает вход после signin/OAuth при включённой 2FA (кука `bnn_2fa`).
   *
   * @param code Шесть цифр из TOTP-приложения.
   * @returns Профиль и полная сессия.
   */
  async verifyTwoFactor(code: string): Promise<User> {
    const profile = await this.request<User>(
      "/api/auth/2fa/verify",
      {
        method: "POST",
        body: JSON.stringify({ code }),
      },
      {
        401: "Время истекло — войдите снова",
        403: "Неверный код",
      }
    );

    if (!profile) {
      throw new ApiError("Профиль не найден", 500);
    }

    return profile;
  }

  /**
   * Завершает пользовательскую сессию на бэкенде.
   *
   * @returns Ответ сервера или `null`, если тела нет.
   */
  async logOut(): Promise<void> {
    await this.request("/api/auth/logout", {
      method: "POST",
    });
  }

  /**
   * Запрашивает список заметок постранично.
   *
   * @param limit Лимит заметок в запросе.
   * @param offset Смещение.
   * @returns Список заметок в формате ответа сервера.
   */
  async getNotes(limit = 10, offset = 0, cache?: RequestCache): Promise<Note[]> {
    const notes = await this.request<Note[]>(`/api/notes/all?limit=${limit}&offset=${offset}`, {
      cache,
    });
    return notes ?? [];
  }

  /**
   * Участники заметки, кроме текущего пользователя.
   *
   * @param noteId Идентификатор заметки.
   * @returns Список с логином, ролью и аватаром.
   */
  async getCollaborators(noteId: string): Promise<NoteCollaborator[]> {
    const result = await this.request<{ items: NoteCollaborator[] }>(
      `/api/notes/${encodeURIComponent(noteId)}/collaborators`
    );
    return result?.items ?? [];
  }

  /**
   * Приглашает пользователя в заметку.
   *
   * @param noteId Идентификатор заметки.
   * @param login Логин приглашаемого.
   * @param role Права. По умолчанию только чтение.
   */
  async addCollaborator(
    noteId: string,
    login: string,
    role: "viewer" | "editor" = "viewer"
  ): Promise<void> {
    await this.request(
      `/api/notes/${encodeURIComponent(noteId)}/collaborators`,
      {
        method: "POST",
        body: JSON.stringify({ login: login.trim(), role }),
      },
      {
        400: "Проверьте логин и выбранные права. Пригласить себя нельзя.",
        403: "Предоставлять доступ может только владелец заметки",
        404: "Заметка или пользователь не найдены",
      }
    );
  }

  /**
   * Забирает у пользователя доступ к заметке.
   *
   * @param noteId Идентификатор заметки.
   * @param userId Идентификатор участника.
   */
  async removeCollaborator(noteId: string, userId: string): Promise<void> {
    await this.request(
      `/api/notes/${encodeURIComponent(noteId)}/collaborators/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    );
  }

  /**
   * Открывает WebSocket совместного редактирования.
   * На `https` протокол `wss`, иначе `ws`. Сессия уходит кукой.
   *
   * @param noteId Идентификатор уже сохранённой заметки.
   * @returns Соединение с `/api/ws/notes/{id}`.
   */
  openNoteSocket(noteId: string): WebSocket {
    const url = new URL(
      `${this.baseUrl}/api/ws/notes/${encodeURIComponent(noteId)}`,
      window.location.origin
    );

    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

    return new WebSocket(url);
  }
  /**
   * Токены для ИИ-ассистентов, сначала новые.
   *
   * @returns Список токенов без самих секретов.
   */
  async getApiTokens(): Promise<ApiToken[]> {
    const tokens = await this.request<ApiToken[]>("/api/auth/api-tokens", { cache: "no-store" });
    return tokens ?? [];
  }

  /**
   * Создаёт токен для ИИ-ассистента.
   *
   * @param name Название, чтобы потом понять, где токен используется.
   * @returns Токен с секретом. Секрет показывается один раз.
   */
  async createApiToken(name: string, days = 90): Promise<CreatedApiToken> {
    const token = await this.request<CreatedApiToken>(
      "/api/auth/api-tokens",
      { method: "POST", body: JSON.stringify({ name, expires_in_days: days }) },
      {
        400: "Проверьте название и срок действия токена",
        409: "Уже 10 токенов. Отзовите ненужный и попробуйте снова",
      }
    );
    if (!token) {
      throw new ApiError("Не удалось создать токен", 500);
    }
    return token;
  }

  /**
   * Отзывает токен. Ассистент с ним сразу теряет доступ.
   *
   * @param id Идентификатор токена.
   */
  async revokeApiToken(id: string): Promise<void> {
    await this.request(
      `/api/auth/api-tokens/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      { 404: "Токен уже отозван" }
    );
  }

  /**
   * Запрашивает заметки, отмеченные избранными.
   *
   * @returns Список избранных заметок.
   */
  async getFavorites(cache?: RequestCache): Promise<Note[]> {
    return (await this.request<Note[]>("/api/notes/favorites", { cache })) ?? [];
  }

  /**
   * Ставит или снимает отметку избранного у заметки.
   *
   * @param id Идентификатор заметки.
   * @param favorite `true` добавляет в избранное, `false` убирает.
   */
  async setFavorite(id: string, favorite: boolean): Promise<void> {
    await this.request(`/api/notes/${encodeURIComponent(id)}/favorite`, {
      method: favorite ? "POST" : "DELETE",
    });
  }

  async importMarkdown(
    file: File,
    signal: AbortSignal
  ): Promise<{ id: string; warnings: string[] }> {
    const form = new FormData();
    form.append("file", file);
    const response = await this.requestResponse("/api/notes/import/markdown", {
      method: "POST",
      body: form,
      signal,
    });
    const data: unknown = await response.json();
    if (
      response.status !== 201 ||
      !isRecord(data) ||
      !isUuid(data.id) ||
      !Array.isArray(data.warnings) ||
      !data.warnings.every((code): code is string => typeof code === "string")
    ) {
      throw new ApiError("Сервер не подтвердил импорт Markdown", 502);
    }
    return { id: data.id, warnings: data.warnings };
  }

  async exportMarkdown(id: string, signal: AbortSignal): Promise<Blob> {
    const response = await this.requestResponse(
      `/api/notes/${encodeURIComponent(id)}/export/markdown`,
      { cache: "no-store", signal }
    );
    if (
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "text/markdown"
    ) {
      throw new ApiError("Сервер не вернул файл Markdown", 502);
    }
    return response.blob();
  }

  /**
   * Отправляет запрос на создание новой заметки.
   *
   * @param input Начальные данные заметки - название и идентификатор родительской заметки.
   * @returns Созданная заметка в формате ответа сервера.
   */
  async createNote(input: { title?: string; parent_note_id?: string } = {}): Promise<Note> {
    const note = await this.request<Note>("/api/notes", {
      method: "POST",
      body: JSON.stringify(input),
    });
    if (!note) {
      throw new ApiError("Не удалось создать заметку", 500);
    }
    return note;
  }

  /**
   * Отправляет обновлённую версию заметки.
   *
   * @param id Идентификатор заметки.
   * @param data Содержимое заметки.
   * @returns Заметка в формате ответа сервера.
   */
  async updateNote(
    id: string,
    data: { title: string; blocks: BlockInput[]; tag_ids?: string[]; expected_version: number }
  ): Promise<Note> {
    const note = await this.request<Note>(`/api/notes/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
    if (!note) {
      throw new ApiError("Заметка не найдена", 404);
    }
    return note;
  }

  async saveNoteIcon(
    id: string,
    icon: File | { id: string; background: string } | null
  ): Promise<Note> {
    const form = icon instanceof File ? new FormData() : null;
    if (form && icon instanceof File) form.append("icon", icon);
    const note = await this.request<Note>(
      `/api/notes/${encodeURIComponent(id)}/icon`,
      {
        method: form ? "PUT" : icon ? "PATCH" : "DELETE",
        body: form ?? (icon ? JSON.stringify(icon) : undefined),
      },
      {
        403: "Нет доступа к изменению иконки",
        404: "Заметка или сервис оформления недоступны",
        413: "Файл иконки больше 5 МБ",
        415: "Выберите изображение JPEG, PNG или WebP",
      }
    );
    if (note?.id !== id || !Object.hasOwn(note, "note_icon")) {
      throw new Error("Сервер не подтвердил изменение иконки");
    }
    return note;
  }

  async getFreshNote(id: string, signal?: AbortSignal): Promise<Note> {
    return this.getNote(id, signal, "no-store");
  }

  /**
   * Запрашивает PDF-версию сохранённой заметки.
   *
   * @param id Идентификатор заметки.
   * @param signal Сигнал отмены запроса.
   * @returns Готовый PDF-файл.
   */
  async exportNotePdf(id: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.requestResponse(
      `/api/notes/${encodeURIComponent(id)}/export/pdf`,
      {
        method: "GET",
        cache: "no-store",
        signal,
      },
      {
        400: "Некорректный идентификатор заметки",
        401: "Войдите снова, чтобы экспортировать заметку",
        403: "Нет доступа к экспорту заметки",
        404: "Заметка или вложение не найдены",
        422: "Не удалось обработать содержимое заметки",
        429: "Сервис экспорта занят. Повторите попытку через несколько секунд",
        500: "Не удалось сформировать PDF",
        502: "Сервис формирования PDF недоступен",
        504: "Превышено время ожидания формирования PDF",
      }
    );

    const pdf = await response.blob();

    if (pdf.type.split(";")[0].trim() !== "application/pdf" || pdf.size === 0) {
      throw new Error("Сервер вернул некорректный PDF-файл");
    }

    return pdf;
  }

  /** Сохраняет готовую обложку, загружает фото или удаляет оформление. */
  async saveNoteCover(
    id: string,
    selection: File | { preset_id: string; color: string } | null
  ): Promise<Note> {
    const form = selection instanceof File ? new FormData() : null;
    if (form && selection instanceof File) form.append("header", selection);

    const note = await this.request<Note>(
      `/api/notes/${encodeURIComponent(id)}/header`,
      {
        method: form ? "PUT" : selection ? "PATCH" : "DELETE",
        body: form ?? (selection ? JSON.stringify(selection) : undefined),
      },
      {
        400: "Не удалось сохранить выбранную обложку",
        401: "Войдите снова, чтобы изменить обложку",
        403: "Нет доступа к изменению обложки",
        404: "Заметка не найдена или доступ к ней закрыт",
        413: "Файл обложки больше 5 МБ",
        415: "Выберите изображение JPEG, PNG или WebP",
      }
    );
    if (!note || note.id !== id) {
      throw new ApiError("Сервер не подтвердил изменение обложки", 500);
    }
    return note;
  }

  async applyNoteOperations(id: string, body: string): Promise<{ version: number }> {
    const result = await this.request<{ version: number }>(
      `/api/notes/${encodeURIComponent(id)}/operations`,
      { method: "POST", body }
    );
    if (!result || !Number.isSafeInteger(result.version) || result.version < 1) {
      throw new Error("Сервер не подтвердил сохранение блоков");
    }
    return result;
  }
  /**
   * Запрашивает одну заметку по id.
   *
   * @param id Идентификатор заметки.
   * @returns Заметка в формате ответа сервера.
   */
  async getNote(id: string | number, signal?: AbortSignal, cache?: RequestCache): Promise<Note> {
    const note = await this.request<Note>(
      `/api/notes/${encodeURIComponent(id)}`,
      { signal, cache },
      {
        400: "Некорректный адрес заметки",
        404: "Заметка не найдена",
      }
    );
    if (!note) {
      throw new ApiError("Заметка не найдена", 404);
    }
    return note;
  }

  /**
   * Удаляет заметку.
   *
   * @param id Идентификатор заметки.
   */
  async deleteNote(id: string): Promise<void> {
    await this.request(`/api/notes/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /**
   * Загружает файл в блок заметки.
   *
   * @param blockId Идентификатор блока.
   * @param file Файл вложения.
   * @returns Метаданные загруженного файла.
   */
  async uploadAttachment(blockId: string, file: File): Promise<Attachment> {
    const body = new FormData();
    body.append("file", file);

    const attachment = await this.request<Attachment>(
      `/api/blocks/${encodeURIComponent(blockId)}/attachments`,
      { method: "POST", body },
      {
        413: "Файл больше 10 МБ",
        415: "Можно загрузить только JPEG, PNG, WebP, GIF или PDF",
      }
    );
    if (!attachment) {
      throw new ApiError("Не удалось загрузить файл", 500);
    }
    return attachment;
  }

  /**
   * Удаляет вложение.
   *
   * @param id Идентификатор вложения.
   */
  async deleteAttachment(id: string): Promise<void> {
    await this.request(`/api/attachments/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /**
   * Запрашивает теги пользователя, отсортированные по названию.
   *
   * @returns Список тегов.
   */
  async getTags(cache?: RequestCache): Promise<Tag[]> {
    const tags = await this.request<Tag[]>("/api/tags", { cache });
    return tags ?? [];
  }

  /**
   * Создаёт тег.
   *
   * @param input Название и цвет.
   * @returns Созданный тег.
   */
  async createTag(input: TagInput): Promise<Tag> {
    const tag = await this.request<Tag>(
      "/api/tags",
      { method: "POST", body: JSON.stringify(input) },
      { 400: "Название от 1 до 30 символов", 409: "Тег с таким названием уже есть" }
    );
    if (!tag) {
      throw new ApiError("Не удалось создать тег", 500);
    }
    return tag;
  }

  /**
   * Меняет название и цвет тега.
   *
   * @param id Идентификатор тега.
   * @param input Новые название и цвет.
   * @returns Обновлённый тег.
   */
  async updateTag(id: string, input: TagInput): Promise<Tag> {
    const tag = await this.request<Tag>(
      `/api/tags/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify(input) },
      {
        400: "Название от 1 до 30 символов",
        404: "Тег не найден",
        409: "Тег с таким названием уже есть",
      }
    );
    if (!tag) {
      throw new ApiError("Тег не найден", 404);
    }
    return tag;
  }

  /**
   * Удаляет тег и снимает его со всех заметок.
   *
   * @param id Идентификатор тега.
   */
  async deleteTag(id: string): Promise<void> {
    await this.request(
      `/api/tags/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      { 404: "Тег не найден" }
    );
  }

  /**
   * Загружает профиль текущего пользователя и записывает его в store.
   *
   * @returns Профиль пользователя.
   */
  getProfile(): Promise<User> {
    return this.request<User>("/api/auth/me").then((profile) => {
      if (!profile) {
        throw new ApiError("Профиль не найден", 404);
      }
      return profile;
    });
  }

  /**
   * Меняет пароль текущего пользователя.
   *
   * @param oldPassword Текущий пароль.
   * @param newPassword Новый пароль.
   */
  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    await this.request(
      "/api/auth/password",
      {
        method: "PUT",
        body: JSON.stringify({
          old_password: oldPassword,
          new_password: newPassword,
        }),
      },
      {
        400: "Смена пароля недоступна для этого аккаунта",
        403: "Неверный старый пароль",
        413: "Тело запроса больше 4096 байт",
      }
    );
  }

  /**
   * Загружает аватар и обновляет профиль в store.
   *
   * @param file Файл изображения (JPEG, PNG или WebP).
   * @returns Обновлённый профиль.
   */
  async updateAvatar(file: File): Promise<User> {
    const body = new FormData();
    body.append("avatar", file);

    const profile = await this.request<User>(
      "/api/auth/avatar",
      {
        method: "PUT",
        body,
      },
      {
        400: "Нет файла в поле avatar",
        413: "Файл больше 5 МБ",
        415: "Формат не jpeg, png или webp",
      }
    );

    if (!profile) {
      throw new ApiError("Профиль не найден", 404);
    }

    return profile;
  }

  /**
   * Собирает URL аватара для `<img src>`.
   *
   * @param avatar Путь или URL из профиля; `null` — дефолтная картинка.
   * @returns Абсолютный или относительный URL.
   */
  avatarUrl(avatar: string | null): string {
    if (!avatar) {
      return "";
    }
    const url = avatar.startsWith("http") ? avatar : `${this.baseUrl}${avatar}`;
    return safeResourceUrl(url);
  }

  /**
   * Запрашивает новый QR для подключения 2FA.
   * Сервер сразу сохраняет новый секрет: предыдущий QR становится недействительным.
   * Адрес нужно освободить через URL.revokeObjectURL, когда картинка больше не нужна.
   *
   * @returns Временный URL PNG 256×256.
   */
  async generateTwoFactorQr(): Promise<string> {
    const response = await this.requestResponse(
      "/api/auth/2fa/generate",
      {},
      { 409: "Двухфакторная аутентификация уже включена" }
    );

    const image = await response.blob();
    return URL.createObjectURL(image);
  }

  /**
   * Подтверждает код из приложения и включает 2FA.
   *
   * @param code Шесть цифр из TOTP-приложения.
   * @returns Профиль с is_2fa_enabled: true.
   */
  async enableTwoFactor(code: string): Promise<User> {
    await this.request(
      "/api/auth/2fa/enable",
      {
        method: "POST",
        body: JSON.stringify({ code }),
      },
      {
        400: "Сначала запросите QR-код",
        401: "Нужно войти в аккаунт",
        403: "Неверный код",
      }
    );

    return this.getProfile();
  }

  /**
   * Отключает 2FA кодом из приложения.
   *
   * @param code Шесть цифр из TOTP-приложения.
   * @returns Профиль с is_2fa_enabled: false.
   */
  async disableTwoFactor(code: string): Promise<User> {
    await this.request(
      "/api/auth/2fa/disable",
      {
        method: "POST",
        body: JSON.stringify({ code }),
      },
      {
        401: "Нужно войти в аккаунт",
        403: "Неверный код",
      }
    );

    return this.getProfile();
  }
}

/**
 * Единый экземпляр API-клиента приложения.
 */
export const api = new Api(getApiUrl());
