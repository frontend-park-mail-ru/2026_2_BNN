import { api, ApiError } from "@/api";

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

export interface NoteSocketMessage {
  type: (typeof TYPES)[number];
  note_id: string;
  user_id?: string;
  connection_id?: string;
  payload?: unknown;
}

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

  function retry(): void {
    if (stopped) return;

    timer = window.setTimeout(() => void connect(), retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  }

  async function connect(): Promise<void> {
    try {
      await api.getNote(noteId);

      if (stopped) return;

      const current = api.openNoteSocket(noteId);
      socket = current;

      current.addEventListener("open", () => {
        retryDelay = 1000;
        options.onOpen?.();
      });

      current.addEventListener("message", (event) => {
        if (stopped || socket !== current) return;

        const message = parseMessage(event.data, noteId);

        if (message) options.onMessage(message);
      });

      current.addEventListener("close", () => {
        if (stopped || socket !== current) return;

        socket = null;
        options.onDisconnect?.();
        retry();
      });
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
      window.clearTimeout(timer);
      socket?.close();
      socket = null;
    },
  };
}
