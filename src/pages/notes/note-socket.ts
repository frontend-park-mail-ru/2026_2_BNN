import { api } from "@/api";
import type { Note } from "@/types/note";

export type NoteSnapshot = Note & Required<Pick<Note, "blocks" | "tags">>;

/** Проверяет поля снимка, которые читает редактор. */
function isSnapshot(value: unknown, id: string): value is NoteSnapshot {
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
        typeof block.content.text === "string"
    ) &&
    Array.isArray(note.tags) &&
    note.tags.every(
      (tag) =>
        typeof tag?.id === "string" && typeof tag.name === "string" && typeof tag.color === "string"
    )
  );
}

/** Поддерживает соединение для одной заметки и закрывает его при смене маршрута. */
export function openNoteSocket(
  id: string,
  onSnapshot: (snapshot: NoteSnapshot) => void
): () => void {
  const url = new URL("/api/ws/notes/" + encodeURIComponent(id), window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  let stopped = false;
  let socket: WebSocket | undefined;
  let listeners: AbortController | undefined;
  let retryTimer: number | undefined;
  let retryDelay = 1000;
  let checkedSession = false;

  function connect(): void {
    if (stopped) return;
    const connection = new WebSocket(url);
    const events = new AbortController();
    listeners = events;
    socket = connection;
    let receivedSnapshot = false;

    connection.addEventListener(
      "message",
      (event: MessageEvent) => {
        if (connection !== socket || typeof event.data !== "string") return;
        let message: { type?: string; note_id?: string; payload?: unknown } | null;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (message?.note_id !== id) return;
        if (message.type === "session_expired") {
          receivedSnapshot = false;
          connection.close();
          return;
        }
        if (message.type === "access_revoked" || message.type === "note_deleted") {
          stop();
          return;
        }
        if (
          (message.type === "note_snapshot" || message.type === "note_updated") &&
          isSnapshot(message.payload, id)
        ) {
          receivedSnapshot = true;
          checkedSession = false;
          retryDelay = 1000;
          onSnapshot(message.payload);
        }
      },
      { signal: events.signal }
    );

    connection.addEventListener(
      "close",
      () => {
        events.abort();
        if (connection !== socket) return;
        socket = undefined;
        listeners = undefined;
        retryTimer = window.setTimeout(async () => {
          if (!receivedSnapshot && !checkedSession) {
            // При отказе в Upgrade браузер не показывает HTTP-статус. Защищённый
            // HTTP-запрос задействует штатное обновление access-cookie при 401.
            checkedSession = true;
            await api.getProfile().catch(() => {});
          }
          connect();
        }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
      },
      { once: true, signal: events.signal }
    );
  }

  function stop(): void {
    stopped = true;
    listeners?.abort();
    listeners = undefined;
    window.clearTimeout(retryTimer);
    socket?.close();
    socket = undefined;
  }

  connect();
  return stop;
}
