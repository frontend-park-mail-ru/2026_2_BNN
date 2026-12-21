/** Формирует безопасное имя файла из заголовка заметки. */
function getNoteFileName(title: string, extension: "md" | "pdf"): string {
  const name = title
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();

  return `${name || "Без названия"}.${extension}`;
}

/**
 * Запускает скачивание экспортированной заметки.
 */
export function downloadNote(file: Blob, title: string, extension: "md" | "pdf"): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");

  try {
    link.href = url;
    link.download = getNoteFileName(title, extension);

    document.body.append(link);
    link.click();
  } finally {
    link.remove();

    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}
