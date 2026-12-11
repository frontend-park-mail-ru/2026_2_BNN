import { NOTE_ICON_PRESETS, APPEARANCE_COLORS } from "@/pages/notes/cover-presets";
import type { Note as ApiNote } from "@/types/note";
import type { NoteStateItem as Note } from "@/flux/notes/note-action-types";

/**
 * Приводит заметку API к формату, удобному для UI.
 *
 * @param note Исходная заметка из API.
 * @returns Заметка для шаблонов и поиска.
 */
export function normalizeNote(note: ApiNote): Note {
  const title = note.title;
  const blocks = note.blocks ?? [];
  const header = note.header ?? "";

  const decoration = note.note_icon;
  const preset =
    decoration?.kind === "preset"
      ? NOTE_ICON_PRESETS.find(({ id }) => id === decoration.id)
      : undefined;
  const iconUrl =
    preset?.src ??
    (decoration?.kind === "image" && /^\/note-icons\/[a-f0-9-]+\.webp$/i.test(decoration.url)
      ? decoration.url
      : "");
  const iconBackground =
    decoration?.kind === "preset"
      ? APPEARANCE_COLORS.find(({ id }) => id === decoration.background)?.color
      : undefined;

  return {
    id: note.id,
    version:
      typeof note.version === "number" && Number.isSafeInteger(note.version) && note.version > 0
        ? note.version
        : null,
    orderVersion: note.order_version ?? null,
    role:
      note.role === "owner" || note.role === "editor" || note.role === "viewer" ? note.role : null,
    parentId: note.parent_note_id ?? null,
    title: title,
    blocks: blocks,
    isLoaded: Array.isArray(note.blocks),
    text: blocks.map((block) => block.content.text).join(" "),
    tags: note.tags ?? [],
    tagsLoaded: Array.isArray(note.blocks) || Array.isArray(note.tags),
    icon: note.icon ?? "",
    iconUrl,
    iconBackground,
    headerUrl: /^\/headers\/[a-f0-9-]+\.(?:jpe?g|png|webp)$/i.test(header) ? header : "",
  };
}
