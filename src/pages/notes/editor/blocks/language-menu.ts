import { mountAnchoredPopover } from "@/components/anchored-popover";
import { runnable, supported } from "../code-run/service";

const languages = [
  ...runnable,
  "typescript",
  "html",
  "css",
  "json",
  "sql",
  "bash",
  "rust",
  "java",
  "http",
  "markdown",
  "yaml",
];

/** Подключает выбор языка для блока кода. */
export function mountLanguageMenu(page: HTMLElement, main: HTMLElement, signal: AbortSignal) {
  const panel = page.querySelector<HTMLElement>("#note-languages")!;
  const menu = mountAnchoredPopover(panel, signal, { align: "start", maxHeight: 256 });
  let field: HTMLInputElement | undefined;
  let active = -1;
  const items = languages.map((name, index) => {
    const item = document.createElement("div");
    item.setAttribute("role", "option");
    item.id = "note-language-" + index;
    item.textContent = name;
    item.toggleAttribute("data-runnable", supported(name));
    item.addEventListener("click", () => choose(name), { signal });
    return item;
  });
  panel.replaceChildren(...items);
  let visible = items;

  function choose(name: string) {
    if (!field || field.readOnly || !field.isConnected || !menu.isAnchor(field)) return;
    field.value = name;
    menu.close();
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function highlight(index: number) {
    visible[active]?.classList.remove("is-active");
    active = index;
    const item = visible[index];
    if (!item) {
      field?.removeAttribute("aria-activedescendant");
      return;
    }
    field?.setAttribute("aria-activedescendant", item.id);
    item.classList.add("is-active");
    item.scrollIntoView({ block: "nearest" });
  }

  function show(input: HTMLInputElement, filter = "") {
    if (input.readOnly) return;
    highlight(-1);
    field = input;
    visible = items.filter((item, index) => {
      item.hidden =
        !languages[index].includes(filter) &&
        !(languages[index] === "cpp" && "c++".includes(filter));
      item.setAttribute("aria-selected", String(languages[index] === input.value.toLowerCase()));
      return !item.hidden;
    });
    if (!visible.length) return menu.close();
    menu.open(input);
    panel.scrollTop = 0;
    if (!filter)
      panel.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }

  panel.addEventListener(
    "pointerdown",
    (event) => {
      if (event.target !== panel) event.preventDefault();
    },
    { signal }
  );
  panel.addEventListener("pointermove", () => highlight(-1), { signal });
  main.addEventListener(
    "click",
    ({ target }) => {
      if (target instanceof HTMLInputElement && target.matches("[data-language]")) show(target);
    },
    { signal }
  );
  main.addEventListener(
    "input",
    ({ target, isTrusted }) => {
      if (isTrusted && target instanceof HTMLInputElement && target.matches("[data-language]"))
        show(target, target.value.trim().toLowerCase());
    },
    { signal }
  );
  main.addEventListener(
    "focusout",
    ({ target }) => {
      if (target === field) menu.close();
    },
    { signal }
  );
  main.addEventListener(
    "keydown",
    (event) => {
      const input = event.target;
      if (
        !(input instanceof HTMLInputElement) ||
        !input.matches("[data-language]") ||
        input.readOnly ||
        event.isComposing
      )
        return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!menu.isAnchor(input)) show(input);
        const step = event.key === "ArrowDown" ? 1 : -1;
        highlight(
          active === -1 && step === -1
            ? visible.length - 1
            : (active + step + visible.length) % visible.length
        );
      } else if (menu.isAnchor(input) && (event.key === "Escape" || event.key === "Enter")) {
        event.preventDefault();
        if (event.key === "Enter" && active >= 0) choose(visible[active].textContent!);
        else menu.close();
      }
    },
    { signal }
  );
  return menu;
}
