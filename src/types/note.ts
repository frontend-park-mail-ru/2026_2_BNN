import type { Tag } from "@/types/tag";

/** Тип содержимого блока заметки. */
export type BlockType =
  | "subnote"
  | "text"
  | "heading"
  | "subtitle"
  | "bulleted"
  | "numbered"
  | "checklist"
  | "quote"
  | "table"
  | "code"
  | "file"
  | "image";

/** Содержимое блока заметки. */
export interface BlockContent {
  type: BlockType;
  text?: string;
  rows?: readonly (readonly string[])[];
  language?: string;
  checked?: boolean;
  attachmentId?: string;
  widthPercent?: number;
  url?: string;
  size?: number;
  childNoteId?: string;
}

/** Блок заметки с идентификатором. */
export interface NoteBlock {
  id: string;
  version?: number;
  content: BlockContent;
}

/** Блок, который клиент отправляет при сохранении заметки. */
export interface BlockInput {
  id?: string;
  content: BlockContent;
}

export type NoteRole = "owner" | "editor" | "viewer";

/** Заметка в формате ответа бэкенда. */
export interface Note {
  id: string;
  version?: number;
  order_version?: number;
  role?: NoteRole;
  parent_note_id?: string | null;
  title: string;
  blocks?: NoteBlock[];
  /** Есть только в ответах на одну заметку. */
  tags?: Tag[];
  icon?: string | null;
  note_icon?: NoteIcon | null;
  header?: string | null;
  cover?:
    { kind: "preset"; preset_id: string; color: string } | { kind: "image"; url: string } | null;
  created_at: string;
  updated_at: string;
}

export type NoteIcon =
  { kind: "preset"; id: string; background: string } | { kind: "image"; url: string };
