import { api, ApiError } from "@/api";

const active = "/__calendar_user";
const endpoint = "/api/calendar/push/";
const storage = () => caches.open("bnn-push");
/** Очищает локальное состояние push-уведомлений при завершении сессии. */
export async function clearPush() {
  try {
    if (!("serviceWorker" in navigator)) return;
    await (await storage()).delete(active);
    const reg = await navigator.serviceWorker.getRegistration();
    for (const notice of (await reg?.getNotifications()) ?? [])
      if (notice.data?.type === "note_reminder") notice.close();
  } catch {
    /* Storage may be disabled. */
  }
}
/** Отключает push-уведомления календаря. */
export async function disablePush() {
  if (!("serviceWorker" in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  try {
    if (sub)
      await api.request(endpoint + "unsubscribe", {
        method: "POST",
        body: JSON.stringify({ endpoint: sub.endpoint }),
        signal: AbortSignal.timeout(4000),
      });
  } finally {
    await clearPush();
    await sub?.unsubscribe();
  }
}
/** Управляет настройками push-уведомлений календаря. */
export async function pushSettings(user: string) {
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window))
    return;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg?.active) return;
  const cache = await storage();
  const owner = await (await cache.match(active))?.text();
  if (owner && owner !== user) await clearPush();
  const sub = await reg.pushManager.getSubscription();
  if (owner === user && sub) return { enabled: true, toggle: disablePush };
  const config = await api.request<{ enabled: boolean; public_key?: string }>(endpoint + "config", {
    cache: "no-store",
  });
  const key = config?.public_key;
  if (!config?.enabled || !key) return;
  return {
    enabled: false,
    async toggle() {
      if ((await Notification.requestPermission()) !== "granted") throw Error();
      const bytes = Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
        c.charCodeAt(0)
      );
      const subscribe = () =>
        reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
      let current = sub ?? (await subscribe());
      const register = () =>
        api.request(endpoint + "subscriptions", {
          method: "POST",
          body: JSON.stringify(current.toJSON()),
        });
      try {
        await register();
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "push_subscription_conflict")) throw e;
        await current.unsubscribe();
        current = await subscribe();
        await register();
      }
      await cache.put(active, new Response(user));
    },
  };
}
