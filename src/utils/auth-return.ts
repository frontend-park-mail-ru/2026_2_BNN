import { isInvitePath } from "@/utils/note-invite";
import { UUID_PATTERN } from "@/utils/uuid";
const RETURN_NOTE_KEY = "bnn:return-note";
const NOTE_PATH = new RegExp(`^/notes/${UUID_PATTERN}$`, "i");
let memoryPath: string | null = null;

/**
 * Запоминает адрес заметки, чтобы после входа вернуть пользователя сюда.
 * Чужой путь стирает сохранённый.
 *
 * @param path Адрес заметки или приглашения.
 */
export function rememberNotePath(path: string): void {
  memoryPath = NOTE_PATH.test(path) || isInvitePath(path) ? path : null;
  try {
    if (memoryPath) sessionStorage.setItem(RETURN_NOTE_KEY, memoryPath);
    else sessionStorage.removeItem(RETURN_NOTE_KEY);
  } catch {
    return;
  }
}

/**
 * Забирает сохранённый адрес и сразу его забывает.
 *
 * @returns Путь заметки или `/notes`, если сохранённого адреса нет.
 */
export function takeNotePath(): string {
  let path = memoryPath;
  try {
    path ??= sessionStorage.getItem(RETURN_NOTE_KEY);
  } catch {
    path = memoryPath;
  }
  rememberNotePath("");
  return path && (NOTE_PATH.test(path) || isInvitePath(path)) ? path : "/notes";
}

/** У нового аккаунта есть доступ к своим заметкам и возможность принять приглашение. */
export function resetReturnAfterSignup(): void {
  const path = takeNotePath();
  if (isInvitePath(path)) rememberNotePath(path);
}
