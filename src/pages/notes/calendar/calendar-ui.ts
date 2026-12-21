export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}
export function action(text: string, click: () => void, cls = "") {
  const b = element("button", text, cls);
  b.type = "button";
  b.onclick = click;
  return b;
}
