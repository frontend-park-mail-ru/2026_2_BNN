import { api, ApiError } from "@/api";
import { isUuid } from "@/utils/uuid";
import type { CalendarSync } from "./calendar-sync";

/** Управляет удалением уведомлений из списка. */
export function notificationDeletion(
  signal: AbortSignal,
  sync: CalendarSync,
  onChange: (id: string, missing: boolean) => void
) {
  const pending = new Set<string>();

  return {
    pending: (id: string) => pending.has(id),
    async remove(id: string, button: HTMLButtonElement, status: HTMLElement) {
      if (pending.has(id) || signal.aborted) return;
      if (!sync.active()) {
        status.textContent = "Сессия истекла. Войдите снова.";
        return;
      }
      if (!isUuid(id)) {
        status.textContent = "Не удалось удалить уведомление. Некорректный ID.";
        return;
      }
      pending.add(id);
      button.disabled = true;
      status.textContent = "";
      try {
        await api.request("/api/notifications/" + encodeURIComponent(id), {
          method: "DELETE",
          signal,
        });
        if (sync.active()) onChange(id, false);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 404 && sync.active()) {
          onChange(id, true);
          return;
        }
        sync.checkSession(error);
        status.textContent = sync.active()
          ? "Не удалось удалить уведомление. Попробуйте ещё раз."
          : "Сессия истекла. Войдите снова.";
      } finally {
        pending.delete(id);
        button.disabled = false;
      }
    },
  };
}

export type NotificationDeletion = ReturnType<typeof notificationDeletion>;
