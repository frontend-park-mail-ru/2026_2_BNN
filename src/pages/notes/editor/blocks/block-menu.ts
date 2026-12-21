import type { BlockType } from "@/types/note";
import { runtimeConfigStore } from "@/flux/runtime/runtime-store";
import type { AttachmentRequest } from "@/pages/notes/files/attachments";
import { toBlockView } from "@/pages/notes/editor/blocks/block-view";
import { placeCaret } from "@/pages/notes/editor/text/caret";
import { BLOCK_OPTIONS } from "@/pages/notes/editor/constants";
import type { EditorDocument } from "@/pages/notes/editor/document";
/**
 * Открывает меню типа блока по `/` и заменяет блок выбранным типом.
 *
 * @param options DOM заметки, сохранение и вставка файла.
 * @returns Команды меню, которые вызывает контроллер редактора.
 */
export function createBlockMenu(options: {
  mainRegion: HTMLElement;
  document: EditorDocument;
  timerSave: () => void;
  attachFile: (
    block: HTMLElement,
    requested: AttachmentRequest,
    replaceSlash: boolean
  ) => Promise<void>;
  createSubnote: (block: HTMLElement) => void;
  showToast: (message: string) => void;
}) {
  const { mainRegion, timerSave, attachFile } = options;
  const { replaceBlock } = options.document;

  function syncAttachmentOptions(): void {
    const { attachmentUploadDenied } = runtimeConfigStore.getState();
    const menu = mainRegion.querySelector<HTMLElement>("[data-block-menu]");
    menu
      ?.querySelectorAll<HTMLButtonElement>(
        '[data-block-option="file"], [data-block-option="image"]'
      )
      .forEach((button) => {
        if (button.disabled === attachmentUploadDenied) return;
        const focused = button === document.activeElement;
        button.disabled = attachmentUploadDenied;
        if (button.disabled) {
          button.classList.remove("block-menu__item_active");
          if (focused) menu.focus({ preventScroll: true });
        }
      });
  }

  /**
   * Показывает меню типа блока.
   *
   * @param block Блок, в котором ввели `/`.
   */
  function openBlockMenu(block: HTMLElement, fromToolbar = false): void {
    closeBlockMenu();
    block.insertAdjacentHTML(
      "beforeend",
      Handlebars.partials["block-menu"]({ options: BLOCK_OPTIONS })
    );

    const menu = block.querySelector<HTMLElement>("[data-block-menu]");
    const content = block.closest<HTMLElement>(".notebook__content");
    if (!menu || !content) {
      return;
    }
    menu.toggleAttribute("data-from-toolbar", fromToolbar);
    syncAttachmentOptions();
    const selectOption = (button: HTMLElement | null): void => {
      menu.querySelector(".block-menu__item_active")?.classList.remove("block-menu__item_active");
      button?.classList.add("block-menu__item_active");
    };
    const selectPointerOption = (event: PointerEvent): void => {
      if (event.pointerType === "touch" || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>("[data-block-option]:not(:disabled)");
      if (
        menu.hasAttribute("data-pointer-selection") &&
        button?.classList.contains("block-menu__item_active")
      )
        return;
      menu.setAttribute("data-pointer-selection", "");
      selectOption(button);
    };
    menu.addEventListener("pointerover", selectPointerOption);
    menu.addEventListener("pointermove", selectPointerOption);
    menu.addEventListener("pointerleave", () => {
      if (menu.hasAttribute("data-pointer-selection")) selectOption(null);
    });
    menu.addEventListener("focusin", (event) => {
      if (
        !(event.target instanceof HTMLElement) ||
        !event.target.matches("[data-block-option]:focus-visible")
      )
        return;
      menu.removeAttribute("data-pointer-selection");
      selectOption(event.target);
    });

    const gap = 6;
    const edgePadding = 8;
    const contentTop = content.getBoundingClientRect().top + content.clientTop;
    const blockRect = block.getBoundingClientRect();
    const menuHeight = menu.getBoundingClientRect().height;

    const viewport = window.visualViewport;
    const topEdge = viewport?.offsetTop ?? 0;
    const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight);
    const visibleTop = Math.max(topEdge, contentTop) + edgePadding;
    const visibleBottom = Math.min(bottomEdge, contentTop + content.clientHeight) - edgePadding;

    const spaceBelow = Math.max(0, visibleBottom - blockRect.bottom - gap);
    const spaceAbove = Math.max(0, blockRect.top - visibleTop - gap);
    const openAbove = menuHeight > spaceBelow && spaceAbove > spaceBelow;
    const availableHeight = openAbove ? spaceAbove : spaceBelow;

    menu.style.maxHeight = `${Math.min(menuHeight, availableHeight)}px`;

    if (openAbove) {
      menu.style.top = "auto";
      menu.style.bottom = `calc(100% + ${gap}px)`;
    }
    if (fromToolbar) menu.focus({ preventScroll: true });
    if (runtimeConfigStore.consumeAttachmentUploadRestored()) {
      options.showToast("Вложения снова можно добавлять.");
    }
  }

  /**
   * Убирает меню типа блока.
   */
  function closeBlockMenu(): void {
    mainRegion.querySelector("[data-block-menu]")?.remove();
  }

  /**
   * Сдвигает подсветку пункта меню блока.
   *
   * @param menu Открытое меню.
   * @param step `1` вниз, `-1` вверх.
   */
  function moveBlockMenu(menu: HTMLElement, step: number): void {
    menu.removeAttribute("data-pointer-selection");
    const items = Array.from(
      menu.querySelectorAll<HTMLElement>(
        "[data-block-option]:not(:disabled), [data-selection-type]"
      )
    );
    if (!items.length) return;
    const current = items.findIndex((item) => item.classList.contains("block-menu__item_active"));
    const nextIndex =
      current < 0 && step < 0 ? items.length - 1 : (current + step + items.length) % items.length;
    const next = items[nextIndex];
    items[current]?.classList.remove("block-menu__item_active");
    next.classList.add("block-menu__item_active");
    if (menu.contains(document.activeElement) && menu !== document.activeElement) {
      next.focus({ preventScroll: true });
    }
    next.scrollIntoView({ block: "nearest" });
  }

  /**
   * Меняет тип блока. При запрете загрузки оставляет меню открытым, чтобы показать недоступные пункты.
   *
   * @param block Текущий блок.
   * @param type Новый тип.
   */
  function chooseBlockType(block: HTMLElement, type: BlockType): void {
    const fromToolbar = !!block.querySelector("[data-block-menu][data-from-toolbar]");
    if (type === "file" || type === "image") {
      if (runtimeConfigStore.getAttachmentPolicy().uploadEnabled) closeBlockMenu();
      void attachFile(block, type, !fromToolbar);
      return;
    }

    closeBlockMenu();
    if (fromToolbar) {
      const text = block.querySelector<HTMLElement>("[data-block-text]");
      if (block.dataset.blockType !== "text" || text?.textContent) {
        const inserted = options.document.insertBlockAfter(block, "text");
        const newBlock = inserted?.closest<HTMLElement>("[data-block]");
        if (!newBlock) return;
        block = newBlock;
      }
    }

    if (type === "subnote") {
      options.createSubnote(block);
      return;
    }

    const next = replaceBlock(
      block,
      toBlockView({ id: block.dataset.blockId ?? "", content: { type, text: "" } })
    );
    if (type === "code" || type === "table") {
      if (!next.nextElementSibling) options.document.insertBlockAfter(next, "text");
      next.querySelector<HTMLElement>(type === "code" ? "textarea" : "[data-rows]")?.focus();
    }
    const text = next.querySelector<HTMLElement>("[data-block-text]");
    if (text) {
      placeCaret(text, false);
    }
    timerSave();
  }
  return { openBlockMenu, closeBlockMenu, moveBlockMenu, chooseBlockType, syncAttachmentOptions };
}
