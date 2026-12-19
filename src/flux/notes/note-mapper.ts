import {
  NOTE_ICON_PRESETS,
  NOTE_COVER_PRESETS,
  APPEARANCE_COLORS,
} from "@/domain/notes/cover-presets";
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
  const header = (note.cover?.kind === "image" ? note.cover.url : note.header) ?? "";
  const cover = note.cover?.kind === "preset" ? note.cover : undefined;
  const coverPresetId = NOTE_COVER_PRESETS.find(({ id }) => id === cover?.preset_id)?.id;
  const coverColor = APPEARANCE_COLORS.find(
    ({ color }) => color === cover?.color?.toUpperCase()
  )?.color;

  const decoration = note.note_icon;
  const preset =
    decoration?.kind === "preset"
      ? NOTE_ICON_PRESETS.find(({ id }) => id === decoration.id)
      : undefined;
  const iconUrl =
    preset?.src ??
    (decoration?.kind === "image" &&
    /^\/note-icons\/[a-f0-9-]+\.(?:jpe?g|png|webp)$/i.test(decoration.url)
      ? decoration.url
      : "");
  const iconBackground =
    decoration?.kind === "preset"
      ? APPEARANCE_COLORS.find(
          ({ id, color }) =>
            id === decoration.background || color === decoration.background?.toUpperCase()
        )?.color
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
    text: blocks
      .map(({ content }) =>
        content.type === "table" ? content.rows?.flat().join(" ") : content.text
      )
      .join(" "),
    tags: note.tags ?? [],
    tagsLoaded: Array.isArray(note.blocks) || Array.isArray(note.tags),
    icon: note.icon ?? "",
    iconUrl,
    iconBackground,
    iconPresetId: preset?.id,
    headerUrl: !cover && /^\/headers\/[a-f0-9-]+\.(?:jpe?g|png|webp)$/i.test(header) ? header : "",
    coverPresetId,
    coverColor,
  };
}
