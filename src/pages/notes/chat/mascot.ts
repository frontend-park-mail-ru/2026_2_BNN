const MASCOTS = {
  token: ["token-type", "token-juggle", "token-plug"],
  chat: ["chat-popup", "chat-dialog", "chat-search"],
};

const shown: Partial<Record<keyof typeof MASCOTS, string>> = {};

/**
 * Показывает случайного маскота. Два раза подряд один и тот же не выпадает.
 *
 * @param target Элемент пустого экрана, картинку рисуют стили по `data-mascot`.
 * @param kind Экран: подключение нейросети или новый чат.
 */
export function showMascot(target: HTMLElement, kind: keyof typeof MASCOTS): void {
  const last = shown[kind];
  const options = MASCOTS[kind].filter((name) => name !== last);
  const next = options[Math.floor(Math.random() * options.length)]!;
  shown[kind] = target.dataset.mascot = next;
}
