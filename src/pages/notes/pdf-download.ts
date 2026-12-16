/** Формирует безопасное имя PDF-файла из заголовка заметки. */
function getPdfFileName(title: string): string {
  const name = title
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();

  return `${name || "Без названия"}.pdf`;
}

/**
 * Запускает скачивание готового PDF-документа.
 *
 * @param pdf PDF-файл, полученный от сервера.
 * @param title Заголовок заметки.
 */
export function downloadNotePdf(pdf: Blob, title: string): void {
  const url = URL.createObjectURL(pdf);
  const link = document.createElement("a");

  try {
    link.href = url;
    link.download = getPdfFileName(title);

    document.body.append(link);
    link.click();
  } finally {
    link.remove();

    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}
