import { api, ApiError } from "@/api";

import type { Note } from "@/types/note";

/** Снимок заметки, в котором редактору хватает блоков, тегов и версии. */
export type NoteSnapshot = Note & Required<Pick<Note, "blocks" | "tags" | "version">>;

/** Проверяет поля снимка, которые читает редактор. */
export function isNoteSnapshot(value: unknown, id: string): value is NoteSnapshot {
  if (!value || typeof value !== "object") return false;
  const note = value as Partial<NoteSnapshot>;
  return (
    note.id === id &&
    typeof note.title === "string" &&
    typeof note.version === "number" &&
    Number.isSafeInteger(note.version) &&
    note.version > 0 &&
    Array.isArray(note.blocks) &&
    note.blocks.every(
      (block) =>
        typeof block?.id === "string" &&
        typeof block.content?.type === "string" &&
        (block.content.type === "table"
          ? Array.isArray(block.content.rows) &&
            block.content.rows.every(
              (row: unknown) => Array.isArray(row) && row.every((cell) => typeof cell === "string")
            )
          : typeof block.content.text === "string")
    ) &&
    Array.isArray(note.tags) &&
    note.tags.every(
      (tag) =>
        typeof tag?.id === "string" && typeof tag.name === "string" && typeof tag.color === "string"
    )
  );
}

const TYPES = [
  "note_snapshot",
  "note_updated",
  "cursor_move",
  "presence",
  "user_joined",
  "user_left",
  "user_updated",
  "access_changed",
  "access_revoked",
  "note_deleted",
  "session_expired",
] as const;

/** Сообщение сервера по сокету заметки. Чужой `note_id` и неизвестный `type` отбрасываются. */
export interface NoteSocketMessage {
  type: (typeof TYPES)[number];
  note_id: string;
  user_id?: string;
  connection_id?: string;
  payload?: unknown;
}

/** Позиция каретки, которую клиент отправляет как `cursor_move`. */
export interface NoteCursor {
  version: number;
  block_id: string;
  offset: number;
  anchor?: { block_id: string; offset: number };
  focus?: { block_id: string; offset: number };
}

function parseMessage(data: unknown, noteId: string): NoteSocketMessage | null {
  if (typeof data !== "string") return null;

  let value: unknown;

  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }

  if (!value || typeof value !== "object") return null;

  const message = value as Record<string, unknown>;

  const type = TYPES.find((item) => item === message.type);
  if (message.note_id !== noteId || !type) return null;

  return {
    type,
    note_id: noteId,
    user_id: typeof message.user_id === "string" ? message.user_id : undefined,
    connection_id: typeof message.connection_id === "string" ? message.connection_id : undefined,
    payload: message.payload,
  };
}

/**
 * Держит сокет одной заметки и переподключается с паузой от 1 до 30 секунд.
 * Перед повтором проверяет доступ. 401, 403 и 404 повтор останавливают.
 *
 * @param noteId Идентификатор заметки.
 * @param options Разбор сообщений, потеря доступа и обрыв.
 * @returns Отправка курсора и закрытие. После `close` новых попыток нет.
 */
export function connectNoteSocket(
  noteId: string,
  options: {
    onMessage: (message: NoteSocketMessage) => void;
    onUnavailable: (status: number) => void;
    onOpen?: () => void;
    onDisconnect?: () => void;
  }
) {
  let stopped = false;
  let socket: WebSocket | null = null;
  let timer: number | undefined;
  let retryDelay = 1000;
  let listeners: AbortController | undefined;
  const lifetime = new AbortController();

  function retry(): void {
    if (stopped) return;

    timer = window.setTimeout(() => void connect(true), retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  }

  async function connect(checkAccess = false): Promise<void> {
    try {
      if (checkAccess) await api.getFreshNote(noteId, lifetime.signal);

      if (stopped) return;

      const current = api.openNoteSocket(noteId);
      const events = new AbortController();
      listeners = events;
      socket = current;

      current.addEventListener(
        "open",
        () => {
          options.onOpen?.();
        },
        { signal: events.signal }
      );

      current.addEventListener(
        "message",
        (event) => {
          if (stopped || socket !== current) return;

          const message = parseMessage(event.data, noteId);

          if (!message) return;
          if (message.type === "session_expired") {
            current.close();
            return;
          }
          if (message.type === "note_snapshot") retryDelay = 1000;
          options.onMessage(message);
        },
        { signal: events.signal }
      );

      current.addEventListener(
        "close",
        () => {
          events.abort();
          if (stopped || socket !== current) return;

          socket = null;
          listeners = undefined;
          options.onDisconnect?.();
          retry();
        },
        { once: true, signal: events.signal }
      );
    } catch (error) {
      if (stopped) return;

      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        stopped = true;
        options.onUnavailable(error.status);
        return;
      }

      retry();
    }
  }

  void connect();

  return {
    sendCursor(cursor: NoteCursor): boolean {
      if (socket?.readyState !== WebSocket.OPEN) return false;

      socket.send(JSON.stringify({ type: "cursor_move", note_id: noteId, payload: cursor }));
      return true;
    },
    close(): void {
      stopped = true;
      lifetime.abort();
      listeners?.abort();
      listeners = undefined;
      window.clearTimeout(timer);
      socket?.close();
      socket = null;
    },
  };
}
