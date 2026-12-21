const warnings: Record<string, string> = {
  table_as_text: "Таблица сохранена как текст.",
  code_block_as_text: "Блок кода сохранён как текст.",
  inline_code_as_text: "Код внутри строки сохранён как текст.",
  image_as_text: "Подпись и путь к изображению сохранены как текст.",
  link_as_text: "Подпись и адрес ссылки сохранены как текст.",
  html_as_text: "HTML-разметка сохранена как текст.",
  divider_as_text: "Разделитель сохранён как текст.",
  heading_level_simplified: "Уровни заголовков упрощены.",
  list_in_quote_flattened: "Список внутри цитаты упрощён.",
  complex_list_flattened: "Вложенность или оформление сложного списка упрощены.",
  list_start_normalized: "Нумерация списка начинается с 1.",
  unsupported_block_as_text: "В файле есть неподдерживаемая разметка.",
};

const errors: Record<number, string> = {
  400: "Выберите один файл Markdown и попробуйте снова.",
  403: "Не удалось подтвердить сессию. Обновите страницу и попробуйте снова.",
  413: "Файл слишком большой. Максимум — 1 МиБ.",
  415: "Выберите файл с расширением .md.",
  422: "Не удалось импортировать файл. Проверьте, что он непустой, сохранён в UTF-8 и укладывается в ограничения заметки.",
};

/** Формирует сообщение об ошибке импорта Markdown. */
export function markdownImportError(status?: number): string {
  return (
    (status === undefined ? undefined : errors[status]) ??
    "Не удалось завершить импорт. Обновите список заметок перед повторной попыткой."
  );
}

/** Формирует предупреждение о результатах импорта Markdown. */
export function markdownImportWarning(codes: string[]): string {
  const details = [...new Set(codes)].flatMap((code) =>
    Object.hasOwn(warnings, code) ? [warnings[code]] : []
  );
  return ["Заметка создана. Часть оформления упрощена.", ...details].join(" ");
}
