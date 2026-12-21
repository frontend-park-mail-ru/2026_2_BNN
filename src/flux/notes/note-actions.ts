import { api, ApiError, isOfflineError } from "@/api";
import type { BlockInput, Note } from "@/types/note";
import { dispatcher } from "@/flux/app-dispatcher";
import type { NoteStateItem, SaveStatus, LoadError } from "@/flux/notes/note-action-types";
import type { Tag } from "@/types/tag";
import { notesStore } from "@/flux/notes/note-store";
import { tagStore } from "@/flux/tags/tag-store";
import { normalizeNote } from "@/flux/notes/note-mapper";
import { getChecklistChanges } from "@/domain/notes/checklist-changes";
import type { ReadonlyState } from "@/flux/base-store";

const NOTES_LIMIT = 100;
const DETAILS_CONCURRENCY = 4;
let sessionVersion = 0;
let notesRequest: Promise<void> | null = null;
let favoritesRequest: Promise<void> | null = null;
const deletedDuringFavoritesLoad = new Set<string>();
let detailsRequest: Promise<void> | null = null;
const noteRequests = new Map<string, Promise<void>>();
const revisions = new Map<string, number>();
const tagOverrides = new Map<string, Tag | null>();

dispatcher.register((action) => {
  if (action.type === "auth/data-cleared") {
    sessionVersion += 1;
    notesRequest = null;
    favoritesRequest = null;
    deletedDuringFavoritesLoad.clear();
    detailsRequest = null;
    noteRequests.clear();
    revisions.clear();
    tagOverrides.clear();
  }
  if (
    action.type === "notes/updated" ||
    action.type === "notes/deleted" ||
    (action.type === "notes/note-load-failed" && action.error === "missing")
  ) {
    const id = action.type === "notes/updated" ? action.note.id : action.id;
    revisions.set(id, (revisions.get(id) ?? 0) + 1);
  }
  if (action.type === "tags/loaded") {
    const tags = new Map(action.tags.map((tag) => [tag.id, tag]));
    for (const id of tagOverrides.keys()) tagOverrides.set(id, tags.get(id) ?? null);
  }
  if (action.type === "tags/saved") tagOverrides.set(action.tag.id, action.tag);
  if (action.type === "notes/deleted" && favoritesRequest)
    deletedDuringFavoritesLoad.add(action.id);
  if (action.type === "tags/deleted") tagOverrides.set(action.id, null);
});

/** Загружает отметки один раз за сессию. После ошибки вызов можно повторить. */
export function loadFavorites(fresh = false): Promise<void> {
  const version = sessionVersion;
  if (fresh && favoritesRequest)
    return favoritesRequest.then(() =>
      version === sessionVersion ? loadFavorites(true) : undefined
    );
  if (favoritesRequest) return favoritesRequest;
  if (!fresh && notesStore.getState().favoritesStatus === "ready") return Promise.resolve();
  const request = api
    .getFavorites(fresh ? "no-store" : undefined)
    .then((notes) => {
      if (version !== sessionVersion) return;
      const ids = notes.map((note) => note.id).filter((id) => !deletedDuringFavoritesLoad.has(id));
      dispatcher.dispatch({ type: "notes/favorites-loaded", ids });
    })
    .catch((error) => {
      if (fresh) throw error;
      if (version === sessionVersion) dispatcher.dispatch({ type: "notes/favorites-failed" });
    })
    .finally(() => {
      if (version === sessionVersion) {
        favoritesRequest = null;
        deletedDuringFavoritesLoad.clear();
      }
    });
  favoritesRequest = request;
  if (!fresh) dispatcher.dispatch({ type: "notes/favorites-loading" });
  return request;
}

/** Меняет отметку только после подтверждения сервера. */
export async function toggleFavorite(id: string): Promise<void> {
  const state = notesStore.getState();
  if (state.favoritesStatus !== "ready" || id === "new" || state.pendingFavoriteIds.includes(id))
    return;
  const version = sessionVersion;
  const favorite = !state.favoriteIds.includes(id);
  dispatcher.dispatch({ type: "notes/favorite-pending", id });
  try {
    await api.setFavorite(id, favorite);
  } catch (error) {
    if (version !== sessionVersion) return;
    dispatcher.dispatch({ type: "notes/favorite-finished", id });
    throw error;
  }
  if (version === sessionVersion)
    dispatcher.dispatch({ type: "notes/favorite-finished", id, favorite });
}

/**
 * Ждёт запрос и отклоняет его, если за это время вышли или сменили пользователя.
 *
 * @param request Запрос к API.
 * @returns Результат запроса.
 */
async function inCurrentSession<T>(request: Promise<T>): Promise<T> {
  const version = sessionVersion;
  const result = await request;
  if (version !== sessionVersion) {
    throw new Error("Сессия изменилась во время запроса заметки");
  }
  return result;
}

/**
 * Переводит ошибку API в причину, которую понимает store.
 *
 * @param error Пойманная ошибка загрузки.
 * @returns Код ошибки для действия `notes/load-failed` или `notes/note-load-failed`.
 */
function loadError(error: unknown): LoadError {
  if (error instanceof ApiError) {
    if (error.status === 401) return "unauthorized";
    if (error.status === 403) return "forbidden";
    if (error.status === 404 || error.status === 400) return "missing";
  }
  return isOfflineError(error) ? "offline" : "server";
}

/**
 * Приводит ответ API к заметке store и подставляет теги, изменённые после начала запроса.
 *
 * @param note Заметка из API.
 * @returns Заметка для store.
 */
function normalizeLoadedNote(note: Note): NoteStateItem {
  const normalized = normalizeNote(note);
  normalized.tags = normalized.tags.flatMap((tag) => {
    const latest = tagOverrides.has(tag.id) ? tagOverrides.get(tag.id) : tag;
    return latest ? [latest] : [];
  });
  return normalized;
}

/**
 * Копирует заметку из store, чтобы действие не делило объекты с текущим состоянием.
 *
 * @param note Заметка, которую store отдал только для чтения.
 * @returns Изменяемая копия.
 */
function copyNote(note: ReadonlyState<NoteStateItem>): NoteStateItem {
  return {
    ...note,
    blocks: note.blocks.map((block) => ({ ...block, content: { ...block.content } })),
    tags: note.tags.map((tag) => ({ ...tag })),
  };
}

/**
 * Загружает список заметок.
 * Обычная загрузка присоединяется к текущему запросу. Принудительное обновление ждёт его завершения.
 *
 * @param options `retry` обновляет готовый список, `background` делает это без индикатора загрузки.
 */
export function loadNotes(options: { retry?: boolean; background?: boolean } = {}): Promise<void> {
  const version = sessionVersion;
  const force = options.retry || options.background;
  if (notesRequest) {
    if (!force) return notesRequest;
    const reload = () => (version === sessionVersion ? loadNotes(options) : undefined);
    return notesRequest.then(reload, reload);
  }
  if (!force && notesStore.getState().status === "ready") return Promise.resolve();
  const startedRevisions = new Map(revisions);
  const initialIds = new Set(notesStore.getState().notes.map((note) => note.id));
  if (!options.background) dispatcher.dispatch({ type: "notes/loading" });
  const request = Promise.resolve()
    .then(async () => {
      try {
        const loaded: NoteStateItem[] = [];
        let offset = 0;
        while (version === sessionVersion) {
          const page = await api.getNotes(NOTES_LIMIT, offset, force ? "no-store" : undefined);
          if (version !== sessionVersion) return;
          loaded.push(...page.map(normalizeLoadedNote));
          if (page.length < NOTES_LIMIT) break;
          offset += NOTES_LIMIT;
        }
        if (version !== sessionVersion) return;
        const current = notesStore.getState().notes;
        const notes: NoteStateItem[] = loaded.flatMap((note) => {
          const existing = current.find((item) => item.id === note.id);
          const changed = (startedRevisions.get(note.id) ?? 0) !== (revisions.get(note.id) ?? 0);
          if (changed && !existing) return [];
          return [existing && (changed || existing.isLoaded) ? copyNote(existing) : note];
        });
        for (const note of current) {
          if (!initialIds.has(note.id) && !notes.some((item) => item.id === note.id))
            notes.unshift(copyNote(note));
        }
        dispatcher.dispatch({ type: "notes/loaded", notes });
      } catch (error) {
        if (options.background) throw error;
        if (version === sessionVersion)
          dispatcher.dispatch({ type: "notes/load-failed", error: loadError(error) });
      }
    })
    .finally(() => {
      if (notesRequest === request) notesRequest = null;
    });
  notesRequest = request;
  return request;
}

/**
 * Загружает тело и теги одной заметки.
 * Состояние запроса хранится отдельно для каждого id. Уже загруженная заметка не запрашивается снова.
 *
 * @param id Идентификатор заметки.
 * @param options `retry` повторяет запрос после ошибки.
 */
export function loadNote(id: string, options: { retry?: boolean } = {}): Promise<void> {
  const pending = noteRequests.get(id);
  if (pending) return pending;
  const state = notesStore.getState();
  const existing = state.notes.find((note) => note.id === id);
  if (existing?.isLoaded && existing.tagsLoaded) return Promise.resolve();
  if (!options.retry && state.noteLoads[id]?.status === "error") return Promise.resolve();
  const version = sessionVersion;
  const revision = revisions.get(id) ?? 0;
  dispatcher.dispatch({ type: "notes/note-loading", id });
  const request = Promise.resolve()
    .then(async () => {
      try {
        const loaded = await api.getNote(id);
        if (version !== sessionVersion) return;
        const changed = revision !== (revisions.get(id) ?? 0);
        dispatcher.dispatch({
          type: "notes/note-loaded",
          id,
          note: changed ? null : normalizeLoadedNote(loaded),
        });
      } catch (error) {
        if (version !== sessionVersion) return;
        if (revision !== (revisions.get(id) ?? 0)) {
          dispatcher.dispatch({ type: "notes/note-loaded", id, note: null });
        } else {
          dispatcher.dispatch({ type: "notes/note-load-failed", id, error: loadError(error) });
        }
      }
    })
    .finally(() => {
      if (noteRequests.get(id) === request) noteRequests.delete(id);
    });
  noteRequests.set(id, request);
  return request;
}

/**
 * Догружает тела заметок, у которых ещё нет блоков или тегов.
 * Одновременно идёт не больше четырёх запросов. Нужно поиску и фильтру по тегам.
 *
 * @param options `retry` повторяет догрузку после ошибки.
 */
export function loadMissingDetails(
  options: { retry?: boolean; tagsOnly?: boolean; ids?: ReadonlySet<string> } = {}
): Promise<void> {
  if (detailsRequest) return detailsRequest;
  const state = notesStore.getState();
  if (state.status !== "ready" || (!options.retry && state.detailsStatus === "error"))
    return Promise.resolve();
  const queue = state.notes
    .filter(
      (note) =>
        (!options.ids || options.ids.has(note.id)) &&
        (!note.tagsLoaded || (!options.tagsOnly && !note.isLoaded))
    )
    .map((note) => note.id);
  if (!queue.length) return Promise.resolve();
  const version = sessionVersion;
  let failed = false;
  dispatcher.dispatch({ type: "notes/details-status-changed", status: "loading" });
  /** Забирает id из очереди, пока она не опустеет или сессия не сменится. */
  async function worker(): Promise<void> {
    while (queue.length && version === sessionVersion) {
      const id = queue.shift()!;
      await loadNote(id, options);
      if (version !== sessionVersion) return;
      const error = notesStore.getState().noteLoads[id]?.error;
      if (error && error !== "missing") {
        failed = true;
        if (error === "offline" || error === "unauthorized") queue.length = 0;
      }
    }
  }
  const request = Promise.resolve()
    .then(() => Promise.all(Array.from({ length: DETAILS_CONCURRENCY }, worker)))
    .then(() => {
      if (version === sessionVersion)
        dispatcher.dispatch({
          type: "notes/details-status-changed",
          status: failed ? "error" : "ready",
        });
    })
    .finally(() => {
      if (detailsRequest === request) detailsRequest = null;
    });
  detailsRequest = request;
  return request;
}

/**
 * Создаёт заметку и кладёт её в store.
 *
 * @param input Заголовок и родительская заметка. Оба поля необязательны.
 * @returns Созданная заметка в формате API.
 */
export async function createNote(input: {
  title?: string;
  parent_note_id?: string;
}): Promise<Note> {
  const created = await inCurrentSession(api.createNote(input));
  putNote(normalizeLoadedNote({ ...created, blocks: created.blocks ?? [] }));
  return created;
}

/**
 * Сохраняет заголовок, блоки и теги заметки, затем обновляет store.
 * Если ответ не содержит теги, они собираются из справочника и предыдущей заметки.
 *
 * @param id Идентификатор заметки.
 * @param data Новое содержимое.
 * @returns Сохранённая заметка в формате API.
 */
export async function updateNote(
  id: string,
  data: { title: string; blocks: BlockInput[]; tag_ids?: string[] }
): Promise<Note> {
  const baseline = notesStore.getState().notes.find((note) => note.id === id);
  if (!baseline?.isLoaded || baseline.role === "viewer")
    throw new ApiError("Заметка недоступна для редактирования", 403);
  const write = (version: number, blocks: BlockInput[]) =>
    inCurrentSession(api.updateNote(id, { ...data, blocks, expected_version: version }));

  let saved: Note;
  try {
    // У заметки из старого офлайн-кеша может ещё не быть версии.
    if (baseline.version === null) throw new ApiError("Требуется сверка версии", 409);
    saved = await write(baseline.version, data.blocks);
  } catch (error) {
    if (!(error instanceof ApiError) || ![400, 409].includes(error.status)) throw error;
    const latest = await inCurrentSession(api.getNote(id));
    const remoteBlocks = latest.blocks;
    if (
      typeof latest.version !== "number" ||
      !Number.isSafeInteger(latest.version) ||
      latest.version <= (baseline.version ?? 0) ||
      latest.role === "viewer" ||
      notesStore.getState().notes.find((note) => note.id === id)?.role === "viewer" ||
      !remoteBlocks
    )
      throw error;

    const metadataChanged =
      (latest.parent_note_id ?? null) !== baseline.parentId ||
      latest.title !== baseline.title ||
      (data.tag_ids &&
        latest.tags &&
        JSON.stringify(latest.tags.map((t) => t.id).sort()) !==
          JSON.stringify(baseline.tags.map((t) => t.id).sort()));
    // MCP меняет checked. При других удалённых изменениях сохраняем черновик
    // локально в редакторе и не перезаписываем неизвестные правки.
    const changedChecks = getChecklistChanges(baseline.blocks, remoteBlocks);
    if (metadataChanged || !changedChecks) throw new ApiError("Заметка изменилась на сервере", 409);
    if (error.status === 400) {
      if (changedChecks.size) throw new ApiError("Заметка изменилась на сервере", 409);
      throw error;
    }
    const blocks = data.blocks.map((block) => {
      if (!block.id || !changedChecks.has(block.id) || block.content.type !== "checklist")
        return block;
      const checked = changedChecks.get(block.id)!;
      return { ...block, content: { ...block.content, checked } };
    });
    saved = await write(latest.version, blocks);
  }
  const previous = notesStore.getState().notes.find((note) => note.id === id);
  if (!previous) return saved;
  const note = normalizeLoadedNote(saved);
  if (previous.role !== baseline?.role) note.role = previous.role;
  if (!Array.isArray(saved.tags)) {
    const known = [...tagStore.getState().tags, ...(previous?.tags ?? [])];
    note.tags = data.tag_ids
      ? data.tag_ids.flatMap((tagId) => {
          const tag = known.find((item) => item.id === tagId);
          return tag ? [tag] : [];
        })
      : [...(previous?.tags ?? [])];
  }
  putNote(note);
  return saved;
}

/** Применяет снимок после того, как редактор проверил его совместимость с черновиком. */
export function receiveNoteSnapshot(snapshot: Note): void {
  const current = notesStore.getState().notes.find((note) => note.id === snapshot.id);
  if (!current || (snapshot.version ?? 0) <= (current.version ?? 0)) return;
  const note = normalizeLoadedNote(snapshot);
  if (current.role !== null) note.role = current.role;
  putNote(note);
}

/** Оформление и теги могут измениться без новой версии блоков. */
export function syncNoteMetadata(snapshot: Note): void {
  const current = notesStore.getState().notes.find((item) => item.id === snapshot.id);
  if (!current || !current.isLoaded || current.version !== snapshot.version) return;
  const {
    icon,
    iconUrl,
    iconBackground,
    iconPresetId,
    headerUrl,
    coverColor,
    coverPresetId,
    tags,
  } = normalizeLoadedNote(snapshot);
  const next = {
    ...copyNote(current),
    icon,
    iconUrl,
    iconBackground,
    iconPresetId,
    headerUrl,
    coverColor,
    coverPresetId,
    ...(Array.isArray(snapshot.tags) ? { tags } : {}),
  };
  if (!sameNoteContent(current, next)) putNote(next);
}

/** Сохраняет значок заметки в рамках текущей сессии. */
export async function saveNoteIcon(
  id: string,
  selection: Parameters<typeof api.saveNoteIcon>[1]
): Promise<void> {
  const saved = await inCurrentSession(api.saveNoteIcon(id, selection));
  const current = notesStore.getState().notes.find((note) => note.id === id);
  if (!current) return;
  const { icon, iconUrl, iconBackground, iconPresetId } = normalizeNote(saved);
  putNote({ ...copyNote(current), icon, iconUrl, iconBackground, iconPresetId });
}

/** Обновляет обложку по ответу отдельной ручки, сохраняя актуальные блоки и версию редактора. */
export async function saveNoteCover(
  id: string,
  selection: Parameters<typeof api.saveNoteCover>[1]
): Promise<void> {
  const saved = await inCurrentSession(api.saveNoteCover(id, selection));
  const current = notesStore.getState().notes.find((note) => note.id === id);
  if (!current) return;

  const { headerUrl, coverPresetId, coverColor } = normalizeNote(saved);
  if (selection instanceof File && !headerUrl)
    throw new Error("Сервер не вернул адрес новой обложки");
  if (selection && !(selection instanceof File) && (!coverPresetId || !coverColor)) {
    throw new Error("Сервер не подтвердил цвет обложки");
  }
  putNote({ ...copyNote(current), headerUrl, coverPresetId, coverColor });
}

/**
 * Загружает файл блока. Результат отбрасывается, если сессия сменилась во время запроса.
 *
 * @param blockId Идентификатор блока.
 * @param file Файл с устройства.
 * @returns Вложение с адресом.
 */
export function uploadAttachment(blockId: string, file: File) {
  return inCurrentSession(api.uploadAttachment(blockId, file));
}

/**
 * Удаляет вложение. Запрос отбрасывается, если сессия сменилась.
 *
 * @param id Идентификатор вложения.
 */
export function deleteAttachment(id: string): Promise<void> {
  return inCurrentSession(api.deleteAttachment(id));
}

/**
 * Удаляет заметку на сервере и из store. Ответ 404 считается успехом: заметки уже нет.
 *
 * @param id Идентификатор заметки.
 */
export async function deleteNote(id: string): Promise<void> {
  await inCurrentSession(
    api.deleteNote(id).catch((error) => {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    })
  );
  dispatcher.dispatch({ type: "notes/deleted", id });
}

/** Убирает ссылку на удалённую подзаметку из закрытой родительской заметки. */
export async function removeSubnoteLink(parentId: string, childId: string): Promise<void> {
  const parent = await inCurrentSession(api.getFreshNote(parentId));
  const blocks = parent.blocks?.filter(
    ({ content }) => content.type !== "subnote" || content.childNoteId !== childId
  );
  if (!blocks || blocks.length === parent.blocks?.length) return;
  if (!parent.version) throw new Error("Сервер не вернул версию родительской заметки");
  const updated = await inCurrentSession(
    api.updateNote(parentId, {
      expected_version: parent.version,
      title: parent.title,
      blocks: blocks.map(({ id, content }) => ({ id, content })),
    })
  );
  receiveNoteSnapshot({ ...updated, tags: updated.tags ?? parent.tags });
}

/**
 * Сообщает store, на каком этапе автосохранение.
 *
 * @param status Новый статус.
 */
export function setSaveStatus(status: SaveStatus): void {
  dispatcher.dispatch({ type: "notes/save-status-changed", status });
}

/**
 * Кладёт заметку в store: добавляет новую или заменяет существующую с тем же id.
 *
 * @param note Заметка после создания, сохранения или загрузки.
 */
function putNote(note: NoteStateItem): void {
  dispatcher.dispatch({ type: "notes/updated", note });
}

/** Сравнивает заголовок, родителя, блоки и теги. Версию и роль не учитывает. */
function sameNoteContent(previous: ReadonlyState<NoteStateItem>, note: NoteStateItem): boolean {
  return (
    previous.title === note.title &&
    previous.icon === note.icon &&
    previous.iconUrl === note.iconUrl &&
    previous.iconBackground === note.iconBackground &&
    previous.iconPresetId === note.iconPresetId &&
    previous.headerUrl === note.headerUrl &&
    previous.coverPresetId === note.coverPresetId &&
    previous.coverColor === note.coverColor &&
    previous.parentId === note.parentId &&
    JSON.stringify(previous.blocks) === JSON.stringify(note.blocks) &&
    JSON.stringify(previous.tags) === JSON.stringify(note.tags)
  );
}

/**
 * Меняет роль в уже загруженной заметке, не трогая текст.
 *
 * @param id Идентификатор заметки.
 * @param role Новая роль с сервера.
 */
export function applyNoteRole(id: string, role: NoteStateItem["role"]): void {
  const previous = notesStore.getState().notes.find((note) => note.id === id);
  if (previous && previous.role !== role) putNote({ ...copyNote(previous), role });
}

/**
 * Убирает заметку из store и из кэша service worker.
 * На сервер запрос не отправляет: доступ уже отозван или заметку удалили.
 *
 * @param id Идентификатор заметки.
 */
export function forgetNote(id: string, reason?: "forbidden" | "missing"): void {
  dispatcher.dispatch({ type: "notes/deleted", id });
  if (reason) dispatcher.dispatch({ type: "notes/note-load-failed", id, error: reason });
  if ("caches" in window) {
    void window.caches
      .open("bnn-api")
      .then((cache) => cache.delete(`/api/notes/${encodeURIComponent(id)}`, { ignoreVary: true }))
      .catch(() => {});
  }
}

/**
 * Заново читает заметку и кладёт её в store, если за время запроса её не сохранили локально.
 *
 * @param id Идентификатор заметки.
 * @param canApply Проверка, что ответ ещё относится к открытому редактору.
 * @param requireNewerVersion Требовать версию новее той, что уже в store.
 * @returns `updated`, если store изменился, `unchanged`, если версия не новее, `deferred`, если ответ устарел.
 */
export async function refreshNote(
  id: string,
  canApply: () => boolean,
  requireNewerVersion = false
): Promise<"updated" | "unchanged" | "deferred"> {
  if (!canApply()) return "deferred";

  const version = sessionVersion;
  const revision = revisions.get(id) ?? 0;
  const loaded = await api.getFreshNote(id);

  if (version !== sessionVersion || revision !== (revisions.get(id) ?? 0) || !canApply())
    return "deferred";

  const note = normalizeLoadedNote(loaded);
  const previous = notesStore.getState().notes.find((item) => item.id === id);
  if (requireNewerVersion && (note.version === null || note.version <= (previous?.version ?? 0))) {
    throw new Error("Сервер не вернул более свежую версию заметки");
  }
  if (previous) {
    if (previous.version !== null && (note.version === null || note.version < previous.version))
      return "unchanged";
    if (
      previous.version === note.version &&
      previous.role === note.role &&
      sameNoteContent(previous, note)
    )
      return "unchanged";
  }

  putNote(note);
  return "updated";
}
