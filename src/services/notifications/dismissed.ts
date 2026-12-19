// API поддерживает только отметку о прочтении. Храним только ID, без текста заметок.
export function dismissedNotifications(userId?: string) {
  const key = userId ? "bnn:notifications:hidden:" + userId : null;
  const ids = new Set<string>();
  function restore() {
    if (!key) return;
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(stored)) {
        for (const id of stored) if (typeof id === "string") ids.add(id);
      }
    } catch {
      // При недоступном хранилище список живёт до закрытия страницы.
    }
  }
  restore();
  return {
    has: (id: string) => ids.has(id),
    hide(id: string) {
      restore();
      ids.add(id);
      if (!key) return;
      try {
        localStorage.setItem(key, JSON.stringify([...ids].slice(-1000)));
      } catch {
        // Сохраняем локальное состояние при превышении квоты.
      }
    },
  };
}
