import type { Content } from "pdfmake/interfaces";
import type { BlockContent } from "@/types/note";
import { formatFileMeta } from "./attachments";
import { safeResourceUrl } from "@/utils/url";
import { PDF_COLORS } from "./pdf-styles";

/** Формирует карточку прикреплённого файла или дочерней заметки. */
export function buildPdfCard(name: string, meta: string, link?: string): Content {
  const title = link
    ? { text: name, style: "cardTitle", link }
    : { text: name, style: "cardTitle" };

  return {
    table: {
      widths: [36, 207],
      dontBreakRows: true,
      body: [
        [
          {
            canvas: [
              {
                type: "rect",
                x: 0,
                y: 0,
                w: 36,
                h: 36,
                r: 9,
                color: PDF_COLORS.accentSoft,
              },
              {
                type: "path",
                d: "M12 9 H20 L25 14 V27 H12 Z M20 9 V14 H25 M15 18 H22 M15 22 H22",
                lineColor: PDF_COLORS.text,
                lineWidth: 1.4,
              },
            ],
          },
          {
            stack: [title, { text: meta, style: "cardMeta" }],
          },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      paddingLeft: () => 9,
      paddingRight: (i) => (i === 0 ? 0 : 9),
      paddingTop: () => 9,
      paddingBottom: () => 9,
      fillColor: PDF_COLORS.backgroundSoft,
    },
    margin: [0, 4, 0, 8],
  };
}

/** Загружает изображение и подготавливает его для вставки в PDF. */
async function loadImage(url: string): Promise<Content> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });

  if (!response.ok) {
    throw new Error("Изображение недоступно");
  }

  const bitmap = await createImageBitmap(await response.blob());

  try {
    const scale = Math.min(1, 1500 / bitmap.width, 1950 / bitmap.height);

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));

    const context = canvas.getContext("2d");

    if (!context) {
      throw new Error("Не удалось обработать изображение");
    }

    const width = Math.min(499, 650 * (bitmap.width / bitmap.height), bitmap.width * 0.75);

    const radius = Math.min((9 * canvas.width) / width, canvas.width / 2, canvas.height / 2);

    context.beginPath();
    context.roundRect(0, 0, canvas.width, canvas.height, radius);
    context.clip();
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const image = canvas.toDataURL("image/png");

    if (image === "data:,") {
      throw new Error("Не удалось подготовить PNG");
    }

    return {
      image,
      width,
      style: "image",
    };
  } finally {
    bitmap.close();
  }
}

/** Преобразует изображение или прикреплённый файл в элемент PDF. */
export async function buildPdfAttachment(block: BlockContent): Promise<Content> {
  const name = block.text.trim() || "Вложение";
  const path = safeResourceUrl(block.url ?? "");

  if (!path) {
    return {
      text: `${name} (вложение недоступно)`,
      style: "attachmentUnavailable",
    };
  }

  const link = new URL(path, window.location.origin).href;

  if (block.type === "image") {
    try {
      return await loadImage(link);
    } catch {
      return {
        text: `${name} (изображение не загружено, открыть по ссылке)`,
        link,
        style: "attachment",
      };
    }
  }

  return buildPdfCard(name, formatFileMeta(name, block.size), link);
}
