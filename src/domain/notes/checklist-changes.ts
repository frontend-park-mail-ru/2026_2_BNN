import type { NoteBlock } from "@/types/note";

/** Возвращает изменения галочек, если остальные данные блоков совпадают. */
export function getChecklistChanges(
  previous: readonly NoteBlock[],
  next: readonly NoteBlock[]
): Map<string, boolean> | null {
  if (previous.length !== next.length) return null;

  const changes = new Map<string, boolean>();
  for (const [index, block] of next.entries()) {
    const original = previous[index];
    if (block.id !== original.id) return null;

    const { checked, ...content } = block.content;
    const { checked: previousChecked, ...previousContent } = original.content;
    const fields = Object.keys(content) as (keyof typeof content)[];
    if (
      fields.length !== Object.keys(previousContent).length ||
      fields.some((field) => content[field] !== previousContent[field])
    )
      return null;

    if (!!checked !== !!previousChecked) {
      if (content.type !== "checklist") return null;
      changes.set(block.id, !!checked);
    }
  }
  return changes;
}
