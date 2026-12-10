import { mountAnchoredPopover } from "@/components/anchored-popover";

/** Оформляет выбор роли, оставляя исходный select источником значения формы. */
export function mountRolePicker(dialog: HTMLDialogElement, signal: AbortSignal) {
  const panel = document.createElement("div");
  panel.className = "role-picker__options";
  panel.id = "collaboration-role-options";
  panel.hidden = true;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Варианты доступа");
  dialog.append(panel);

  const popover = mountAnchoredPopover(panel, signal);
  const triggers = new WeakMap<HTMLSelectElement, HTMLButtonElement>();
  const selects = new WeakMap<HTMLButtonElement, HTMLSelectElement>();
  let openedSelect: HTMLSelectElement | undefined;

  function sync(select: HTMLSelectElement): void {
    const button = triggers.get(select);
    if (!button) return;
    const value = select.selectedOptions[0]?.label ?? "";
    button.textContent = value;
    button.setAttribute("aria-label", `${select.getAttribute("aria-label")}: ${value}`);
    button.disabled = select.disabled;
  }

  function decorate(select: HTMLSelectElement): void {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "collaboration-dialog__role role-picker__trigger";
    button.setAttribute("aria-controls", panel.id);
    button.setAttribute("aria-expanded", "false");
    triggers.set(select, button);
    selects.set(button, select);
    select.hidden = true;
    select.after(button);
    sync(select);
  }

  dialog.addEventListener(
    "click",
    ({ target }) => {
      if (!(target instanceof Element)) return;
      const trigger = target.closest<HTMLButtonElement>(".role-picker__trigger");
      const select = trigger && selects.get(trigger);
      if (trigger && select) {
        if (popover.isAnchor(trigger)) {
          popover.close(true);
          return;
        }
        openedSelect = select;
        panel.replaceChildren(
          ...Array.from(select.options, (option) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "role-picker__option";
            button.textContent = option.label;
            button.dataset.roleValue = option.value;
            if (option.value !== "remove")
              button.setAttribute("aria-pressed", String(option.selected));
            button.disabled = option.disabled;
            return button;
          })
        );
        popover.open(trigger);
        panel.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
        return;
      }

      const value = target.closest<HTMLElement>("[data-role-value]")?.dataset.roleValue;
      if (value && openedSelect && !openedSelect.disabled) {
        popover.close(true);
        openedSelect.value = value;
        const current = openedSelect;
        current.dispatchEvent(new Event("change", { bubbles: true }));
        sync(current);
      }
    },
    { signal }
  );

  dialog.addEventListener(
    "keydown",
    (event) => {
      if (!popover.isOpen()) return;
      if (event.key === "Escape" || event.key === "Tab") {
        popover.close(true);
        if (event.key === "Escape") event.preventDefault();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const buttons = Array.from(
        panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")
      );
      if (!buttons.length) return;
      const current = buttons.findIndex((button) => button === document.activeElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      buttons[(current + step + buttons.length) % buttons.length].focus();
      event.preventDefault();
    },
    { signal }
  );
  dialog.addEventListener("close", () => popover.close(), { signal });

  return { decorate, sync, close: popover.close };
}
