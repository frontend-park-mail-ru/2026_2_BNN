/** Создаёт элемент календаря и вставляет текст без разбора HTML. */
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}
/** Создаёт кнопку действия, которая не отправляет форму. */
export function action(text: string, click: () => void, cls = "") {
  const b = element("button", text, cls);
  b.type = "button";
  b.onclick = click;
  return b;
}
