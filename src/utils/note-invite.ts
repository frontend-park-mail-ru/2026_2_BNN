import { api, ApiError } from "@/api";
import type { NoteRole } from "@/types/note";
import { isUuid } from "@/utils/uuid";

const TOKEN = /^[a-zA-Z0-9._~-]{66}$/;
export const isInvitePath = (path: string) =>
  path.startsWith("/invite#") && TOKEN.test(path.slice(8));

/** Фрагмент ссылки не попадает в запрос страницы и Referer. */
export function invitePath(url: URL): string | null {
  const token =
    url.hash.slice(1).replace(/^token=/, "") ||
    url.searchParams.get("token") ||
    url.pathname.split("/").pop() ||
    "";
  return TOKEN.test(token) ? `/invite#${token}` : null;
}

type Invite = { url: string; expires_at: string };
const requests = new Map<string, Promise<string>>();

async function resolveInvite(id: string): Promise<string> {
  const path = `/api/notes/${encodeURIComponent(id)}/invite-link`;
  const read = (method: string) =>
    api.request<{ invite: Invite | null }>(path, { method, cache: "no-store" });
  let invite = (await read("GET"))?.invite;
  if (invite === null || (invite && Date.parse(invite.expires_at) <= Date.now())) {
    invite = (await read("POST"))?.invite;
  }
  const route = invite?.url && invitePath(new URL(invite.url, location.origin));
  if (!route) throw new Error("Invalid invite");
  return location.origin + route;
}

/** Возвращает ссылку с токеном во фрагменте. Одновременные запросы одной заметки используют общий Promise. */
export function inviteUrl(id: string): Promise<string> {
  const pending = requests.get(id);
  if (pending) return pending;
  const request = resolveInvite(id).finally(() => requests.delete(id));
  requests.set(id, request);
  return request;
}

/** Проверяет токен, принимает приглашение и проверяет идентификатор полученной заметки. */
export async function acceptInvite(token: string) {
  if (!TOKEN.test(token)) throw new ApiError("Некорректная ссылка", 404);
  const result = await api.request<{ note_id: string; role: NoteRole }>(
    `/api/note-invites/${token}/accept`,
    { method: "POST", cache: "no-store" }
  );
  if (!result || !isUuid(result.note_id)) throw new Error("Invalid note id");
  return result;
}
