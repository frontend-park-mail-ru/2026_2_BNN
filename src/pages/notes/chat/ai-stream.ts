import type { AIMessageBlock } from "./ai-markdown";
export interface Call {
  id: string;
  name: string;
  arguments: string;
}
export interface Message {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  blocks?: AIMessageBlock[];
  tool_calls?: Call[];
  tool_call_id?: string;
}
type ChatEvent =
  | { event: "message"; data: Message }
  | { event: "delta"; data: { text: string } }
  | { event: "error"; data: { error: string; message: string } }
  | { event: "confirm"; data: { calls: Call[] } }
  | { event: "done"; data: unknown };

/**
 * Собирает события SSE независимо от границ пакетов UTF-8.
 * Завершает чтение после done или error и отменяет оставшуюся часть потока.
 */
export async function readChatStream(
  response: Response,
  accept: (event: ChatEvent) => void
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Пустой поток");
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const event = frame.match(/^event: *(\w+)$/m)?.[1];
        const raw = Array.from(frame.matchAll(/^data: ?(.*)$/gm), (line) => line[1]).join("\n");
        if (!event || !raw) continue;
        accept({ event, data: JSON.parse(raw) } as ChatEvent);
        if (event === "done" || event === "error") return;
      }
      if (done) throw new Error("Поток прерван");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
