const RETURN_KEY = "bnn:onlineconf:return_to";
const KEY_PATH =
  /^\/onlineconf\/keys\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/history)?\/?$/i;

/**
 * Оставляет только адрес внутри OnlineConf на этом же сайте.
 *
 * @param value Путь, который пришёл с параметром возврата.
 * @returns Безопасный путь или `null`.
 */
export function onlineconfReturnPath(value: string): string | null {
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\s]/.test(value)) return null;

  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname !== value) return null;
    if (value === "/onlineconf" || value === "/onlineconf/") return "/onlineconf/";
    if (value === "/onlineconf/admins" || value === "/onlineconf/admins/")
      return "/onlineconf/admins";
    if (value === "/onlineconf/rollout-plans" || value === "/onlineconf/rollout-plans/")
      return "/onlineconf/rollout-plans";
    return value === "/onlineconf/keys/new" || KEY_PATH.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Сохраняет, куда вернуть пользователя из профиля в OnlineConf.
 *
 * @param path Желаемый адрес. Чужой заменяется на `/onlineconf/`.
 * @returns `false`, если `sessionStorage` недоступен.
 */
export function saveOnlineconfReturn(path: string): boolean {
  const target = onlineconfReturnPath(path) ?? "/onlineconf/";
  try {
    sessionStorage.setItem(RETURN_KEY, target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Уходит на сохранённый адрес OnlineConf и забывает его.
 *
 * @returns `true`, если переход начался.
 */
export function returnToOnlineconf(): boolean {
  try {
    const saved = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    const target = saved ? onlineconfReturnPath(saved) : null;
    if (!target) return false;
    window.location.replace(target);
    return true;
  } catch {
    return false;
  }
}
