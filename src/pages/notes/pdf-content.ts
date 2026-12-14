import type { CanvasElement, Content, ContentText, Decoration } from "pdfmake/interfaces";
import type { BlockContent } from "@/types/note";
import type { NoteExportData } from "@/pages/notes/editor/document";
import { renderInlineHtml } from "@/pages/notes/editor/inline-format";
import { buildPdfAttachment, buildPdfCard } from "./pdf-attachment";
import { PDF_COLORS } from "./pdf-styles";
import { buildPdfTags } from "./pdf-tags";

/** Преобразует форматированный текст редактора в текстовые элементы PDF. */
function buildInlineText(value: string): ContentText[] {
  const template = document.createElement("template");
  template.innerHTML = renderInlineHtml(value);

  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const parts: ContentText[] = [];

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    const part: ContentText = { text: node.textContent ?? "" };
    const decorations: Decoration[] = [];

    if (parent?.closest("strong")) part.bold = true;
    if (parent?.closest("em")) part.italics = true;
    if (parent?.closest("u")) decorations.push("underline");
    if (parent?.closest("s")) decorations.push("lineThrough");
    if (decorations.length) part.decoration = decorations;

    parts.push(part);
  }

  return parts.length ? parts : [{ text: " " }];
}

/** Преобразует отдельный блок заметки в элемент PDF. */
function buildPdfBlock(block: BlockContent): Content {
  const text = buildInlineText(block.text);

  switch (block.type) {
    case "heading":
      return {
        text,
        style: "heading",
      };

    case "subtitle":
      return {
        text,
        style: "subtitle",
      };

    case "quote":
      return {
        table: {
          widths: ["*"],
          body: [[{ text, style: "quote" }]],
        },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: (i) => (i === 0 ? 2.25 : 0),
          vLineColor: () => PDF_COLORS.accent,
          paddingLeft: () => 9,
          paddingRight: () => 0,
          paddingTop: () => 0,
          paddingBottom: () => 0,
        },
        margin: [0, 8, 0, 8],
      };

    case "subnote": {
      const name = block.text.trim() || "Без названия";

      const link = block.childNoteId
        ? new URL(`/notes/${encodeURIComponent(block.childNoteId)}`, window.location.origin).href
        : undefined;

      return buildPdfCard(name, "Подзаметка", link);
    }

    case "checklist": {
      const checked = block.checked === true;

      const canvas: CanvasElement[] = [
        {
          type: "rect",
          x: 0.5,
          y: 0.5,
          w: 11,
          h: 11,
          r: 2,
          lineWidth: 1,
          lineColor: checked ? PDF_COLORS.accent : PDF_COLORS.textSecondary,
          color: checked ? PDF_COLORS.accent : PDF_COLORS.background,
        },
      ];

      if (checked) {
        canvas.push({
          type: "polyline",
          points: [
            { x: 3, y: 6 },
            { x: 5, y: 8 },
            { x: 9, y: 4 },
          ],
          lineWidth: 1.5,
          lineColor: PDF_COLORS.text,
        });
      }

      return {
        columns: [
          { width: 12, canvas, margin: [0, 4, 0, 0] },
          {
            width: "*",
            text,
            color: checked ? PDF_COLORS.textSecondary : PDF_COLORS.text,
          },
        ],
        columnGap: 6,
        style: "checklist",
      };
    }

    default:
      return {
        text,
        style: "paragraph",
      };
  }
}

/** Формирует содержимое PDF-документа из данных открытой заметки. */
export async function buildPdfContent(note: NoteExportData): Promise<Content[]> {
  const content: Content[] = [];

  content.push({
    text: note.title || "Без названия",
    style: "noteTitle",
  });

  content.push(...(await buildPdfTags(note.tags)));

  let index = 0;

  while (index < note.blocks.length) {
    const block = note.blocks[index];
    const type = block.type;

    if (type === "image" || type === "file") {
      content.push(await buildPdfAttachment(block));
      index++;
      continue;
    }

    if (type === "numbered" || type === "bulleted") {
      const items: ContentText[] = [];

      while (note.blocks[index]?.type === type) {
        items.push({ text: buildInlineText(note.blocks[index].text) });
        index++;
      }

      content.push(
        type === "numbered" ? { ol: items, style: "list" } : { ul: items, style: "list" }
      );
      continue;
    }

    content.push(buildPdfBlock(block));
    index++;
  }

  return content;
}
