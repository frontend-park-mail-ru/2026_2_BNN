import { toBlockView } from "./block-view";
import type { EditorDocument } from "../document";

/** Обрабатывает клавиши в структурированных блоках, пропуская консоль. */
export function structureKey(event: KeyboardEvent): void {
  const field = event.target;
  if (field instanceof HTMLElement && field.closest("[data-console]")) return;
  if (
    field instanceof HTMLInputElement &&
    field.matches("[data-rows], [data-columns]") &&
    event.key === "Enter"
  ) {
    event.preventDefault();
    field
      .closest("[data-structured]")
      ?.querySelector<HTMLButtonElement>("[data-resize-table]")
      ?.click();
    return;
  }
  if (
    !(field instanceof HTMLTextAreaElement) ||
    field.readOnly ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  )
    return;
  if (field.closest("table")) {
    if (event.key === "Enter") {
      const cell = field.closest("td, th") as HTMLTableCellElement;
      const next =
        cell.parentElement?.nextElementSibling?.children[cell.cellIndex]?.querySelector("textarea");
      if (next) {
        event.preventDefault();
        next.focus();
      }
    }
    return;
  }
  const start = field.selectionStart;
  let insert = "";
  if (event.key === "Escape") {
    field.dataset.exitTab = "true";
    return;
  }
  const exitTab = field.dataset.exitTab;
  delete field.dataset.exitTab;
  if (event.key === "Tab" && !exitTab) insert = "  ";
  if (event.key === "Enter") {
    const prefix = field.value.slice(0, start);
    const indent = prefix.slice(prefix.lastIndexOf("\n") + 1).match(/^[ \t]+/)?.[0];
    if (indent) insert = "\n" + indent;
  }
  if (!insert) return;
  event.preventDefault();
  field.setRangeText(insert, start, field.selectionEnd, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Создаёт команды изменения структуры блоков с проверкой прав редактирования. */
export function createStructureActions(
  page: HTMLElement,
  doc: EditorDocument,
  canEdit: () => boolean,
  save: (field?: HTMLElement) => void,
  toast: (message: string, error?: boolean) => void
) {
  function confirmChange(block: HTMLElement, title: string, apply: () => void) {
    const dialog = page.querySelector<HTMLDialogElement>("[data-structure-confirm]")!;
    dialog.querySelector("h2")!.textContent = title;
    dialog.returnValue = "";
    dialog.onclose = () => {
      dialog.onclose = null;
      if (dialog.returnValue === "confirm" && block.isConnected && canEdit()) apply();
    };
    dialog.showModal();
  }

  return (target: Element): boolean => {
    const panel = target.closest<HTMLElement>("[data-structured]");
    const block = panel?.closest<HTMLElement>("[data-block]");
    if (!block || !panel) return false;
    if (target.closest("[data-copy-code]")) {
      const code = panel.querySelector("textarea")!;
      if (!navigator.clipboard?.writeText) {
        code.select();
        toast("Код выделен. Скопируйте его вручную.");
      } else {
        void navigator.clipboard.writeText(code.value).then(
          () => toast("Код скопирован"),
          () => toast("Не удалось скопировать код", true)
        );
      }
      return true;
    }
    if (!canEdit()) return true;
    if (target.closest("[data-remove-structure]")) {
      confirmChange(
        block,
        block.dataset.blockType === "table" ? "Удалить таблицу?" : "Удалить блок кода?",
        () => {
          block.remove();
          save();
        }
      );
    }
    if (!target.closest("[data-resize-table]")) return true;
    const height = panel.querySelector<HTMLInputElement>("[data-rows]")!;
    const width = panel.querySelector<HTMLInputElement>("[data-columns]")!;
    if (!height.reportValidity() || !width.reportValidity()) return true;
    const h = height.valueAsNumber,
      w = width.valueAsNumber;
    if (h * w > 2500) {
      toast("Выберите размер до 2 500 ячеек.", true);
      return true;
    }
    const cells = doc.readBlock(block)?.rows ?? [];
    const apply = () => {
      const rows = Array.from({ length: h }, (_, r) =>
        Array.from({ length: w }, (_, c) => cells[r]?.[c] ?? "")
      );
      const next = doc.replaceBlock(
        block,
        toBlockView({ id: block.dataset.blockId ?? "", content: { type: "table", rows } })
      );
      next.querySelector("textarea")?.focus({ preventScroll: true });
      save(next.querySelector<HTMLElement>("[data-structured]")!);
    };
    if (cells.some((row, r) => row.some((cell, c) => (r >= h || c >= w) && cell !== ""))) {
      confirmChange(block, "Удалить заполненные ячейки за границами таблицы?", apply);
    } else apply();
    return true;
  };
}
