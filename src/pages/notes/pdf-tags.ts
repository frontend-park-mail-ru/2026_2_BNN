import type { Column, Content } from "pdfmake/interfaces";
import { safeTagColor } from "@/domain/tags";
import type { NoteExportData } from "./editor/document";
import { PDF_STYLES } from "./pdf-styles";

const ROW_WIDTH = 499;
const GAP = 6;

/** Формирует цветные теги заметки с автоматическим переносом на новую строку. */
export async function buildPdfTags(tags: NoteExportData["tags"]): Promise<Content[]> {
  if (!tags.length) return [];

  const { fontSize, font } = PDF_STYLES.tag;
  const fontSpec = `${fontSize}px "${font}"`;

  await document.fonts.load(fontSpec, tags.map((tag) => tag.name).join(""));

  const context = document.createElement("canvas").getContext("2d");

  if (!context) {
    throw new Error("Не удалось измерить теги");
  }

  context.font = fontSpec;

  const rows: Content[] = [];
  let columns: Column[] = [];
  let used = 0;

  for (const tag of tags) {
    const color = safeTagColor(tag.color).slice(0, 7);
    const width = Math.ceil(context.measureText(tag.name).width) + 32;

    if (columns.length && used + GAP + width > ROW_WIDTH) {
      rows.push({
        columns,
        columnGap: GAP,
        unbreakable: true,
        margin: [0, 0, 0, GAP],
      });

      columns = [];
      used = 0;
    }

    used += (columns.length ? GAP : 0) + width;

    columns.push({
      width,
      stack: [
        {
          canvas: [
            {
              type: "rect",
              x: 0,
              y: 0,
              w: width,
              h: 21,
              r: 10.5,
              color,
              fillOpacity: 0.22,
            },
            {
              type: "ellipse",
              x: 12,
              y: 10.5,
              r1: 3,
              r2: 3,
              color,
            },
          ],
        },
        {
          text: tag.name,
          style: "tag",
          margin: [20, -16, 0, 5],
        },
      ],
    });
  }

  rows.push({
    columns,
    columnGap: GAP,
    unbreakable: true,
    margin: [0, 0, 0, 16],
  });

  return rows;
}
