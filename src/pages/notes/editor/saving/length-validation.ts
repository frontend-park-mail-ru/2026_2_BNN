import { TITLE_MAX_LENGTH } from "@/pages/notes/editor/constants";
import type { BlockContent } from "@/types/note";

export const MAX_BLOCK_CONTENT_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
let nextMessageId = 0;

/** Учитывает экранирование HTML и разделителей строк при повторном кодировании JSON в Go. */
export function blockContentBytes(content: BlockContent): number {
  const json = JSON.stringify(content).replace(/[<>&\u2028\u2029]/g, (character) => {
    return "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0");
  });
  return encoder.encode(json).length;
}

function showLengthError(field: HTMLElement, message: string): boolean {
  let hint = field.nextElementSibling;
  if (!hint?.matches("[data-length-error]")) hint = null;

  if (!message) {
    if (hint) {
      hint.remove();
      field.removeAttribute("aria-invalid");
      field.removeAttribute("aria-describedby");
    }
    return true;
  }

  field.setAttribute("aria-invalid", "true");
  if (!hint) {
    hint = document.createElement("p");
    hint.className = "notebook__length-error";
    hint.id = `note-length-error-${++nextMessageId}`;
    hint.setAttribute("data-length-error", "");
    hint.setAttribute("role", "status");
    field.after(hint);
    field.setAttribute("aria-describedby", hint.id);
  }
  if (hint.textContent !== message) hint.textContent = message;
  return false;
}

/** Проверяет длину заголовка в кодовых точках Unicode и обновляет ошибку поля. */
export function validateTitleLength(field: HTMLElement, title: string): boolean {
  const length = Array.from(title).length;
  return showLengthError(
    field,
    length > TITLE_MAX_LENGTH
      ? `Заголовок слишком длинный. ${length} из ${TITLE_MAX_LENGTH} символов.`
      : ""
  );
}

/** Проверяет ограничения размера для типа блока и обновляет ошибку поля. */
export function validateBlockLength(field: HTMLElement, content: BlockContent | null): boolean {
  if (content?.type === "table" || content?.type === "code") {
    return showLengthError(
      field,
      blockContentBytes(content) > MAX_BLOCK_CONTENT_BYTES
        ? "Блок превышает 1 МБ. Перенесите часть данных в другой блок."
        : ""
    );
  }
  // Переносы из буфера станут отдельными блоками при сборке черновика.
  const oversized = content?.text?.split("\n").some((text, index) => {
    const line = index > 0 && content.type === "checklist" ? { checked: false } : {};
    return blockContentBytes({ ...content, ...line, text }) > MAX_BLOCK_CONTENT_BYTES;
  });
  return showLengthError(
    field,
    oversized ? "Текст блока превышает 1 МБ. Перенесите часть текста на новую строку." : ""
  );
}
