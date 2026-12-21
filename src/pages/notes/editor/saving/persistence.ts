import { api, ApiError } from "@/api";
import { notesStore } from "@/flux/notes/note-store";
import * as noteActions from "@/flux/notes/note-actions";
import { createAutosave } from "@/pages/notes/editor/saving/autosave";
import { SAVE_DELAY } from "@/pages/notes/editor/constants";
import {
  validateBlockLength,
  validateTitleLength,
} from "@/pages/notes/editor/saving/length-validation";
import type { BlockContent, Note } from "@/types/note";
import { baseFromNote, createOperationSave, sameContent } from "@/pages/notes/editor/operations";
import type { EditorDocument } from "@/pages/notes/editor/document";

/** Координирует сохранение изменений редактора. */
export function createEditorPersistence(options: {
  mainRegion: HTMLElement;
  document: EditorDocument;
  getNoteId: () => string | undefined;
  needsParent: () => boolean;
  setNoteId: (id: string) => void;
  getNoteTagIds: () => string[];
  isActive: () => boolean;
  canEdit: () => boolean;
  onUnauthorized: () => Promise<void>;
  onSnapshot: (note: Note) => void;
}) {
  const { readTitle, collectBlocks, applyBlockIds } = options.document;
  const hasConflict = () => notesStore.getState().saveStatus === "conflict";
  const uploads = new Map<string, { before: BlockContent; after: BlockContent }>();

  const operations = createOperationSave({
    isCurrent: (id) => options.isActive() && options.getNoteId() === id,
    onSnapshot: options.onSnapshot,
    onDeletedBlocks: (ids) => {
      for (const element of options.mainRegion.querySelectorAll<HTMLElement>("[data-block-id]")) {
        if (ids.includes(element.dataset.blockId ?? "")) {
          element.removeAttribute("data-block-id");
        }
      }
    },
  });

  async function save(): Promise<boolean> {
    if (!options.isActive()) return true;
    if (!options.canEdit() || hasConflict()) return false;

    try {
      const openId = options.getNoteId();
      if (openId && openId !== "new") {
        await operations.finishPending(openId);
        for (const [blockId, upload] of uploads) {
          await operations.syncUpload(openId, blockId, upload.before, upload.after);
          if (uploads.get(blockId) === upload) uploads.delete(blockId);
        }
      }

      if (!options.isActive()) return true;
      if (!options.canEdit() || hasConflict()) return false;

      const title = readTitle();
      const titleField = options.mainRegion.querySelector<HTMLElement>("[data-note-title]");
      let valid = !titleField || validateTitleLength(titleField, title);
      const savedNote = notesStore.getState().notes.find((note) => note.id === openId);
      const savedBlocks = new Map(savedNote?.blocks.map(({ id, content }) => [id, content]));
      for (const field of options.mainRegion.querySelectorAll<HTMLElement>(
        "[data-block-text], [data-structured]"
      )) {
        const block = field.closest<HTMLElement>("[data-block]");
        if (!block) continue;
        const content = options.document.readBlock(block);
        const saved = savedBlocks.get(block.dataset.blockId ?? "");
        const changed = content && (!saved || !sameContent(content, saved));
        if (!validateBlockLength(field, changed ? content : null)) valid = false;
      }
      if (!valid) {
        noteActions.setSaveStatus("error");
        return false;
      }

      const { elements, blocks, skipped } = collectBlocks();
      const tagIds = options.mainRegion.querySelector("[data-note-tags]")
        ? options.getNoteTagIds()
        : undefined;

      let id = options.getNoteId();
      if (
        !id ||
        (id === "new" && !title && !blocks.length && !tagIds?.length && !options.needsParent())
      ) {
        noteActions.setSaveStatus("idle");
        return true;
      }

      noteActions.setSaveStatus("saving");
      const creating = id === "new";
      if (creating) {
        const created = await noteActions.createNote({ title });
        id = created.id;
        options.setNoteId(id);
      }

      const currentId = id;
      const current = () => options.isActive() && options.getNoteId() === currentId;
      const note = notesStore.getState().notes.find((item) => item.id === currentId);

      let base = note ? baseFromNote(note) : null;
      if (!base) {
        const fresh = await api.getFreshNote(currentId);
        if (!current()) return true;
        base = baseFromNote({ ...fresh, orderVersion: fresh.order_version });

        if (
          base &&
          !creating &&
          (!note ||
            note.title !== base.title ||
            note.blocks.length !== base.blocks.length ||
            note.blocks.some(
              (item, index) =>
                item.id !== base!.blocks[index].id ||
                !sameContent(item.content, base!.blocks[index].content)
            ) ||
            note.tags
              .map((tag) => tag.id)
              .sort()
              .join(",") !== [...base.tagIds].sort().join(","))
        ) {
          options.onSnapshot(fresh);
          throw new ApiError("Заметка изменилась на сервере", 409);
        }
      }

      if (base) {
        if (!current() || !options.canEdit() || hasConflict()) return false;

        const draft = blocks.map((block, index) => {
          const id = block.id || crypto.randomUUID();
          elements[index].dataset.blockId = id;
          return { ...block, id };
        });

        await operations.save(base, { title, blocks: draft, tagIds });
        if (current() && !hasConflict()) noteActions.setSaveStatus("saved");
        return true;
      }

      const checkedAtSave = blocks.map((block) => block.content.checked);
      const saved = await noteActions.updateNote(id, { title, blocks, tag_ids: tagIds });

      applyBlockIds(elements, saved.blocks ?? []);
      saved.blocks?.forEach((block, index) => {
        if (block.content.type !== "checklist") return;
        const check = elements[index]?.querySelector<HTMLInputElement>("[data-block-check]");
        if (check && check.checked === checkedAtSave[index]) {
          check.checked = !!block.content.checked;
        }
      });

      for (const element of skipped) element.removeAttribute("data-block-id");
      if (options.isActive() && !hasConflict()) noteActions.setSaveStatus("saved");
      return true;
    } catch (error) {
      if (options.isActive() && !hasConflict()) {
        noteActions.setSaveStatus(
          error instanceof ApiError && error.status === 409 ? "conflict" : "error"
        );
        if (error instanceof ApiError && error.status === 401) void options.onUnauthorized();
      }
      return false;
    }
  }

  const autosave = createAutosave({
    delay: SAVE_DELAY,
    save,
    onPending: () => {
      if (options.isActive()) noteActions.setSaveStatus("idle");
    },
    onFailure: () => {
      if (options.isActive()) noteActions.setSaveStatus("error");
    },
    canSchedule: () => options.isActive() && options.canEdit() && !hasConflict(),
  });

  return {
    autosave,
    resetOperations() {
      uploads.clear();
      operations.reset();
    },
    syncUpload(id: string, before: BlockContent, after: BlockContent) {
      uploads.set(id, { before, after });
    },
  };
}
