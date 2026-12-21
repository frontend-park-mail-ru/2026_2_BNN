import { api, ApiError } from "@/api";
import {
  blockContentBytes,
  MAX_BLOCK_CONTENT_BYTES,
} from "@/pages/notes/editor/saving/length-validation";
import type { BlockContent, Note, NoteBlock } from "@/types/note";

type Block = { id: string; content: BlockContent; version: number | null };
type DraftBlock = Pick<Block, "id" | "content">;
type Draft = { blocks: DraftBlock[]; title: string; tagIds?: string[] };

type Base = {
  id: string;
  version: number;
  orderVersion: number | null;
  blocks: Block[];
  title: string;
  tagIds: string[];
};

type Position = { after_block_id: string | null };
type Expected = { expected_block_version: number };

type Operation = { block_id: string } & (
  | ({ type: "insert_block"; content: BlockContent } & Position)
  | ({ type: "move_block" } & Position & Expected)
  | ({ type: "update_block"; content: BlockContent } & Expected)
  | ({ type: "delete_block" } & Expected)
);

type Batch = {
  request_id: string;
  base_version: number;
  expected_order_version?: number;
  operations: Operation[];
};

type Ack = { version: number };

const positiveVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Сравнивает содержимое блоков без учёта их идентификаторов и версий. */
export function sameContent(a: BlockContent, b: BlockContent): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof BlockContent)[]);
  return [...keys].every((key) => {
    if (key === "rows") return JSON.stringify(a.rows) === JSON.stringify(b.rows);
    if ((key === "text" && a.type === "table") || (key === "language" && a.type === "code"))
      return (a[key] ?? "") === (b[key] ?? "");
    return a[key] === b[key];
  });
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

const sameTags = (a: readonly string[], b: readonly string[]) =>
  sameIds([...a].sort(), [...b].sort());

const ids = (blocks: readonly DraftBlock[]) => blocks.map((block) => block.id);
const conflict = () => new ApiError("Заметка изменилась на сервере", 409);

/** Готовит исходное состояние заметки для вычисления изменений. */
export function baseFromNote(note: {
  id: string;
  version?: number | null;
  orderVersion?: number | null;
  blocks?: readonly NoteBlock[];
  title: string;
  tags?: readonly { id: string }[];
}): Base | null {
  if (
    !positiveVersion(note.version) ||
    !positiveVersion(note.orderVersion) ||
    !note.blocks ||
    !note.tags ||
    note.blocks.some((block) => !positiveVersion(block.version))
  ) {
    return null;
  }

  return {
    id: note.id,
    version: note.version,
    orderVersion: note.orderVersion,
    blocks: note.blocks.map(({ id, content, version }) => ({ id, content, version: version! })),
    title: note.title,
    tagIds: note.tags.map((tag) => tag.id),
  };
}

function confirmedBase(note: Note): Base {
  const result = baseFromNote({ ...note, orderVersion: note.order_version });
  if (!result) throw new Error("Сервер не вернул версии блоков");
  return result;
}

function expected(block: Block): Expected {
  if (!positiveVersion(block.version)) throw conflict();
  return { expected_block_version: block.version };
}

function stableOrder(previous: Block[], draft: DraftBlock[]): Set<string> {
  const positions = new Map(previous.map((block, index) => [block.id, index]));
  const tails: number[] = [];
  const predecessors: number[] = [];

  for (const [index, block] of draft.entries()) {
    const position = positions.get(block.id);
    if (position === undefined) continue;

    let left = 0;
    let right = tails.length;
    while (left < right) {
      const middle = (left + right) >>> 1;
      if (positions.get(draft[tails[middle]].id)! < position) left = middle + 1;
      else right = middle;
    }

    predecessors[index] = left ? tails[left - 1] : -1;
    tails[left] = index;
  }

  const stable = new Set<string>();
  for (let index = tails.at(-1) ?? -1; index !== -1; index = predecessors[index]) {
    stable.add(draft[index].id);
  }
  return stable;
}

function plan(base: Base, draft: DraftBlock[]): Batch | null {
  const operations: Operation[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  const old = new Map(base.blocks.map((block) => [block.id, block]));
  const desired = new Set(ids(draft));
  const stable = stableOrder(base.blocks, draft);

  function add(operation: Operation): boolean {
    let size = encoder.encode(JSON.stringify(operation)).length;
    if ("content" in operation) {
      const contentSize = blockContentBytes(operation.content);
      if (contentSize > MAX_BLOCK_CONTENT_BYTES) {
        throw new ApiError("Содержимое блока превышает 1 МиБ", 413);
      }
      size += contentSize - encoder.encode(JSON.stringify(operation.content)).length;
    }
    if (operations.length === 100 || bytes + size + 1 > 2_090_000) return false;

    operations.push(operation);
    bytes += size + 1;
    return true;
  }

  function build(): Batch | null {
    if (!operations.length) return null;
    const structural = operations.some((operation) => operation.type !== "update_block");
    if (structural && !positiveVersion(base.orderVersion)) throw conflict();

    return {
      request_id: crypto.randomUUID(),
      base_version: base.version,
      ...(structural ? { expected_order_version: base.orderVersion! } : {}),
      operations,
    };
  }

  for (const block of base.blocks) {
    if (
      !desired.has(block.id) &&
      !add({ type: "delete_block", block_id: block.id, ...expected(block) })
    ) {
      return build();
    }
  }

  for (const [index, block] of draft.entries()) {
    const previous = old.get(block.id);
    const position = { after_block_id: draft[index - 1]?.id ?? null };

    if (!previous) {
      if (!add({ type: "insert_block", block_id: block.id, content: block.content, ...position })) {
        return build();
      }
    } else if (!stable.has(block.id)) {
      if (!add({ type: "move_block", block_id: block.id, ...expected(previous), ...position })) {
        return build();
      }
    }
  }

  for (const block of draft) {
    const previous = old.get(block.id);
    if (
      previous &&
      !sameContent(previous.content, block.content) &&
      !add({
        type: "update_block",
        block_id: block.id,
        content: block.content,
        ...expected(previous),
      })
    ) {
      return build();
    }
  }

  return build();
}

function applyBatch(base: Base, batch: Batch, latest: Base): Base {
  const blocks = [...base.blocks];
  const updated = new Set<string>();
  const versions = new Map(latest.blocks.map((block) => [block.id, block]));

  for (const operation of batch.operations) {
    const id = operation.block_id;
    const index = blocks.findIndex((block) => block.id === id);
    updated.add(id);

    if (operation.type === "update_block") {
      blocks[index] = { ...blocks[index], content: operation.content };
    } else if (operation.type === "delete_block") {
      blocks.splice(index, 1);
    } else {
      const block =
        operation.type === "insert_block"
          ? { id, content: operation.content, version: null }
          : blocks.splice(index, 1)[0];
      const nextIndex = blocks.findIndex((item) => item.id === operation.after_block_id) + 1;
      blocks.splice(nextIndex, 0, block);
    }
  }

  return {
    ...base,
    version: latest.version,
    orderVersion:
      batch.expected_order_version === undefined
        ? base.orderVersion
        : sameIds(ids(blocks), ids(latest.blocks))
          ? latest.orderVersion
          : null,
    blocks: blocks.map((block) => {
      if (!updated.has(block.id)) return block;
      const server = versions.get(block.id);
      return {
        ...block,
        version: server && sameContent(server.content, block.content) ? server.version : null,
      };
    }),
  };
}

/** Создаёт механизм сохранения изменений заметки пакетами операций. */
export function createOperationSave(options: {
  isCurrent: (id: string) => boolean;
  onSnapshot: (note: Note) => void;
  onDeletedBlocks: (ids: string[]) => void;
}) {
  let base: Base | null = null;
  let pending: { batch: Batch; serialized: string; ack?: Ack } | undefined;

  const verifyCurrent = (id: string) => {
    if (!options.isCurrent(id)) throw new Error("Редактор уже закрыт");
  };

  async function loadLatest(id: string): Promise<{ note: Note; state: Base }> {
    const note = await api.getFreshNote(id);
    verifyCurrent(id);
    return { note, state: confirmedBase(note) };
  }

  async function finishPending(id: string): Promise<void> {
    const request = pending;
    if (!request || !base) return;

    if (!request.ack) {
      try {
        request.ack = await api.applyNoteOperations(id, request.serialized);
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          pending = undefined;
        }
        throw error;
      }
    }

    verifyCurrent(id);
    const { note, state } = await loadLatest(id);
    if (state.version < request.ack.version) throw new Error("Снимок старее подтверждения");

    base = applyBatch(base, request.batch, state);
    pending = undefined;
    options.onDeletedBlocks(
      request.batch.operations
        .filter((operation) => operation.type === "delete_block")
        .map((operation) => operation.block_id)
    );
    options.onSnapshot(note);
  }

  async function save(initial: Base, draft: Draft): Promise<void> {
    const id = initial.id;
    if (base?.id !== id) {
      base = initial;
      pending = undefined;
    }

    while (true) {
      if (!pending) {
        const batch = plan(base, draft.blocks);
        if (!batch) break;
        pending = { batch, serialized: JSON.stringify(batch) };
      }
      await finishPending(id);
    }

    const titleDirty = base.title !== draft.title;
    const tagsDirty = draft.tagIds !== undefined && !sameTags(base.tagIds, draft.tagIds);
    if (!titleDirty && !tagsDirty) return;

    const { note, state } = await loadLatest(id);
    options.onSnapshot(note);

    if (
      (titleDirty && state.title !== base.title && state.title !== draft.title) ||
      (tagsDirty && !sameTags(state.tagIds, base.tagIds) && !sameTags(state.tagIds, draft.tagIds!))
    ) {
      throw conflict();
    }

    const saved = await api.updateNote(id, {
      title: titleDirty ? draft.title : state.title,
      tag_ids: tagsDirty ? draft.tagIds : undefined,
      expected_version: state.version,
      blocks: state.blocks.map(({ id, content }) => ({ id, content })),
    });
    verifyCurrent(id);

    const result = baseFromNote({ ...saved, orderVersion: saved.order_version });
    const before = new Map(state.blocks.map((block) => [block.id, block.version]));
    const after = new Map(result?.blocks.map((block) => [block.id, block]));

    base = {
      ...base,
      version: result?.version ?? base.version,
      orderVersion:
        result && base.orderVersion === state.orderVersion
          ? result.orderVersion
          : base.orderVersion,
      blocks: base.blocks.map((block) => {
        const written = after.get(block.id);
        return written &&
          block.version === before.get(block.id) &&
          sameContent(block.content, written.content)
          ? { ...block, version: written.version }
          : block;
      }),
      title: titleDirty ? draft.title : base.title,
      tagIds: tagsDirty ? draft.tagIds! : base.tagIds,
    };
    options.onSnapshot(saved);
  }

  async function syncUpload(
    id: string,
    blockId: string,
    before: BlockContent,
    after: BlockContent
  ): Promise<void> {
    if (!base || base.id !== id) return;
    const { note, state } = await loadLatest(id);
    options.onSnapshot(note);
    if (!base || base.id !== id) return;

    const block = state.blocks.find((item) => item.id === blockId);
    if (!block || (!sameContent(before, block.content) && !sameContent(after, block.content))) {
      throw conflict();
    }

    base = {
      ...base,
      blocks: base.blocks.map((item) =>
        item.id === blockId ? { ...item, content: block.content, version: block.version } : item
      ),
    };
  }

  return {
    save,
    finishPending,
    syncUpload,
    reset() {
      base = null;
      pending = undefined;
    },
  };
}
