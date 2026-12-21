import { ApiError } from "@/api";
import { authStore } from "@/flux/auth/auth-store";
import { clearPush } from "@/services/notifications/calendar-push";

export const MINUTE = 60_000;

/** Планирует обновления календаря и откладывает их, пока вкладка скрыта или нет сети. */
export function calendarSync(signal: AbortSignal) {
  const user = authStore.getState().user?.id;
  const watchers = new Set<() => void>();
  let expired = false;
  function active() {
    return !expired && !signal.aborted && !!user && authStore.getState().user?.id === user;
  }
  function wake() {
    for (const check of watchers) check();
  }
  function checkSession(error: unknown) {
    if (active() && error instanceof ApiError && error.status === 401) {
      expired = true;
      void clearPush();
      wake();
    }
  }
  // Focus and visibilitychange often arrive together. Each task has one deadline.
  for (const type of ["online", "offline", "focus"])
    window.addEventListener(type, wake, { signal });
  document.addEventListener("visibilitychange", wake, { signal });
  function task(run: () => void) {
    let timer: number | undefined;
    let due = Infinity;
    let failures = 0;
    function check() {
      clearTimeout(timer);
      if (!active() || document.hidden || !navigator.onLine || !Number.isFinite(due)) return;
      const wait = due - Date.now();
      if (wait > 0) {
        timer = window.setTimeout(check, Math.min(wait, 2147483647));
        return;
      }
      due = Infinity;
      run();
    }
    function schedule(ms: number) {
      due = Date.now() + ms;
      check();
    }
    watchers.add(check);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    return {
      request: () => schedule(0),
      pause: () => schedule(Infinity),
      success(ms = Infinity) {
        failures = 0;
        schedule(ms);
      },
      failure(error: unknown) {
        checkSession(error);
        const retryAfter = error instanceof ApiError ? (error.retryAfter ?? 0) : 0;
        const delay = Math.min(5, 2 ** Math.min(++failures, 3)) * MINUTE;
        schedule(Math.max(delay, retryAfter * 1000));
      },
    };
  }
  return { task, active, checkSession };
}
export type CalendarSync = ReturnType<typeof calendarSync>;
