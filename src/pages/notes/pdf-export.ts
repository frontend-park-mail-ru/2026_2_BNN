import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import { PDF_DEFAULT_STYLE, PDF_STYLES } from "./pdf-styles";

function getPdfFileName(title: string): string {
  const name = title
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();

  return `${name || "Без названия"}.pdf`;
}

export async function exportNoteToPdf(title: string, content: Content[]): Promise<void> {
  const { default: pdfMake } = await import("./pdf-make");

  const documentDefinition: TDocumentDefinitions = {
    pageSize: "A4",
    pageMargins: [48, 48, 48, 48],

    info: {
      title: title.trim() || "Без названия",
      creator: "Brand New Notes",
    },

    defaultStyle: PDF_DEFAULT_STYLE,
    styles: PDF_STYLES,

    /** Не оставляет чекбокс в конце страницы без текста задачи. */
    pageBreakBefore(node, { getFollowingNodesOnPage }) {
      if (node.style !== "checklist" || node.pageNumbers.length < 2) {
        return false;
      }

      return !getFollowingNodesOnPage().some((item) => item.text !== undefined);
    },

    content,
  };

  await pdfMake.createPdf(documentDefinition).download(getPdfFileName(title));
}
