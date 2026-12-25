import { isUuid } from "@/utils/uuid";
import { mountBlockReveal } from "./editor/blocks/reveal";
import { mountCalendar } from "./calendar/calendar";
import { api, ApiError } from "@/api";
import * as authActions from "@/flux/auth/auth-actions";
import { authStore } from "@/flux/auth/auth-store";
import type { ReadonlyState } from "@/flux/base-store";
import type { NoteStateItem as Note } from "@/flux/notes/note-action-types";
import { getChecklistChanges } from "@/domain/notes/checklist-changes";
import * as noteActions from "@/flux/notes/note-actions";
import { notesStore } from "@/flux/notes/note-store";
import { profileStore } from "@/flux/profile/profile-store";
import * as tagActions from "@/flux/tags/tag-actions";
import * as uiActions from "@/flux/ui/ui-actions";
import { uiStore } from "@/flux/ui/ui-store";
import { router, navigate, type PageContext } from "@/router";
import { createNoteEditor, type NoteEditor } from "@/pages/notes/editor/controller";
import { mountNoteAppearance } from "@/pages/notes/appearance/appearance";
import { getNotesElements } from "@/pages/notes/elements";
import { mountScrollFades } from "@/components/scroll-fades";
import { mountMobileSidebar } from "@/pages/notes/sidebar/mobile-sidebar";
import { mountAiChat } from "@/pages/notes/chat/ai-chat";
import { mountAnchoredPopover } from "@/components/anchored-popover";
import { buildNotesView, isFavoritesPath, noteIdFor } from "@/pages/notes/view";
import { getNote } from "@/pages/notes/selectors";
import { mountNotesList } from "@/pages/notes/sidebar/list";
import { mountNotesSearch } from "@/pages/notes/search/search-controller";
import { createTagPicker } from "@/pages/notes/tags/tag-picker";
import { mountProfile } from "@/pages/profile";
import {
  connectNoteSocket,
  isNoteSnapshot,
  type NoteSnapshot,
} from "@/pages/notes/collaboration/socket";
import { mountCollaborationDialog } from "@/pages/notes/collaboration/dialog";
import { createRemoteCursors } from "@/pages/notes/collaboration/cursors";
import { mountShareMenu } from "@/pages/notes/collaboration/share-menu";
import { downloadNote } from "@/pages/notes/files/note-download";
import { rememberNotePath } from "@/utils/auth-return";
import { markdownImportError, markdownImportWarning } from "@/pages/notes/files/markdown-import";

/** Смонтированная страница заметок. Нужна, чтобы отличать устаревший ответ от текущего экрана. */
interface NotesInstance {
  path: string;
  editor: NoteEditor;
  noteId: string | undefined;
  deleting: boolean;
  finishEditing: () => Promise<boolean>;
  dispose: () => void;
  isDeletingChild: () => boolean;
  updateRoute: (context: PageContext) => boolean;
}

let mounted: NotesInstance | null = null;
let pendingFocusNoteId: string | null = null;
let pendingToast: { text: string; error: boolean } | undefined;

/** Собирает модули страницы; состояние запросов и данные принадлежат Flux. */
export class NotesPage {
  /**
   * Меняет открытую заметку внутри уже смонтированной страницы.
   *
   * @param context Новый путь и параметры маршрута.
   * @returns `false`, если страницу нужно перемонтировать целиком.
   */
  updateRoute(context: PageContext): boolean {
    return mounted?.updateRoute(context) ?? false;
  }

  /**
   * Рендерит страницу заметок по текущему маршруту.
   *
   * @param context Путь и параметры маршрута.
   * @returns HTML страницы.
   */
  async render(context: PageContext): Promise<string> {
    return Handlebars.templates["notes"](buildNotesView(context, noteIdFor(context)));
  }

  /**
   * Подключает список, поиск, редактор и диалоги и запускает загрузку заметок.
   *
   * @param root Корневой узел отрисованной страницы.
   * @param context Путь и параметры маршрута.
   */
  mount(root: ParentNode, context: PageContext): void {
    const elements = getNotesElements(root);
    if (!elements) return;
    const {
      page,
      listRegion,
      mainRegion,
      search,
      searchBox,
      searchResults,
      logoutDialog,
      deleteDialog,
      toast,
    } = elements;
    const sidebarTitle = page.querySelector<HTMLElement>("#sidebar-title");
    const sectionLinks = page.querySelectorAll<HTMLAnchorElement>(".sidebar__nav a");
    if (context.path === "/profile") history.replaceState(null, "", "/notes");
    const openedNoteId = noteIdFor(context);
    if (openedNoteId && !context.params.id)
      history.replaceState(null, "", "/notes/" + openedNoteId);
    const isActive = () => mounted === instance;
    let editorRendered = mainRegion.querySelector("[data-note-title]") !== null;
    let mainKey = mainRenderKey(openedNoteId);
    let frame = 0;
    let redirecting = false;
    let childToDelete: string | null = null;
    let sidebarDeleteId: string | null = null;
    let pendingSnapshot: NoteSnapshot | undefined;
    let isExportingPdf = false;
    let noteSocket: ReturnType<typeof connectNoteSocket> | null = null;
    let socketNoteId: string | undefined;
    let selfConnectionId: string | undefined;
    let cursorTimer: number | undefined;
    const events = new AbortController();
    const importButton = page.querySelector<HTMLButtonElement>("[data-import-markdown]")!;
    const markdownInput = page.querySelector<HTMLInputElement>("[data-markdown-file]")!;
    const markdownStatus = page.querySelector<HTMLElement>("[data-markdown-status]")!;
    let importingMarkdown = false;
    const revealBlocks = mountBlockReveal(mainRegion, events.signal);
    const savedActionSelector =
      "[data-note-favorite], [data-appearance-toggle], [data-appearance-mobile], [data-plan], [data-share-open]";
    const draftMessage =
      "Сначала сохраните заметку. Если она пустая, добавьте заголовок или текст.";
    const appearance = mountNoteAppearance(mainRegion, events.signal, showToast);
    const remoteCursors = createRemoteCursors(
      mainRegion,
      () => getNote(editor.noteId)?.version ?? null
    );
    mountScrollFades(page, events.signal);
    const closeMobileSidebar = mountMobileSidebar(page, events.signal);
    const calendar = mountCalendar(page, events.signal);
    const changedNotes = new Set<string>();
    let calendarChanged = false;
    let refreshing = false;
    let queuedWrite = false;
    let refreshTimer: number | undefined;
    events.signal.addEventListener("abort", () => window.clearTimeout(refreshTimer), {
      once: true,
    });

    async function refreshAfterWrite() {
      if (refreshing || !isActive()) return;
      refreshing = true;
      queuedWrite = false;
      const ids = [...changedNotes];
      const refreshCalendar = calendarChanged;
      changedNotes.clear();
      calendarChanged = false;
      const id = editor.noteId;
      try {
        const results = await Promise.allSettled([
          noteActions.loadNotes({ background: true }),
          noteActions.loadFavorites(true),
          tagActions.loadTags(true),
          refreshCalendar && calendar.refresh(),
          ...ids
            .filter((target) => target !== id && getNote(target)?.isLoaded)
            .map((target) =>
              noteActions.refreshNote(target, () => isActive() && editor.noteId !== target)
            ),
          id &&
            id !== "new" &&
            api.getFreshNote(id, events.signal).then((snapshot) => {
              if (!isActive() || editor.noteId !== id) return;
              if (!tagPicker.isBusy() && !editor.isSaving()) noteActions.syncNoteMetadata(snapshot);
              queueSnapshot(snapshot);
            }),
        ]);
        if (isActive() && results.some((result) => result.status === "rejected"))
          showToast("Не все изменения ИИ удалось загрузить. Обновите страницу.", true);
      } finally {
        refreshing = false;
        if (queuedWrite) void refreshAfterWrite();
      }
    }

    mountAiChat(
      page,
      events.signal,
      goToLogin,
      () => editor.noteId || undefined,
      (call) => {
        let target = "";
        try {
          const args = JSON.parse(call.arguments);
          const id = args.note_id ?? args.parent_note_id;
          if (isUuid(id)) target = id;
        } catch {
          // Даже без идентификатора обновляем общие списки.
        }
        queuedWrite = true;
        if (target) changedNotes.add(target);
        calendarChanged ||= call.name === "schedule_note" || call.name === "unschedule_note";
        window.clearTimeout(refreshTimer);
        if (!refreshing) refreshTimer = window.setTimeout(refreshAfterWrite, 120);
      }
    );
    const sidebarActions = page.querySelector<HTMLElement>("[data-sidebar-note-popover]")!;
    const sidebarPopover = mountAnchoredPopover(sidebarActions, events.signal, {
      sideRegion: mainRegion,
    });
    const accessDialog = page.querySelector<HTMLDialogElement>("[data-note-access-dialog]")!;
    let displayedAccessError: string | undefined;
    let sidebarTarget: { id: string; href: string; button: HTMLElement } | undefined;

    const pathObserver = new ResizeObserver(syncBreadcrumbWidth);

    /** Прячет длинную цепочку пути в меню, если она не помещается в шапку заметки. */
    function syncBreadcrumbWidth(): void {
      const trail = mainRegion.querySelector<HTMLElement>(".note-path__trail");
      const nav = trail?.closest<HTMLElement>(".notebook__nav");
      if (!nav || !trail) return;
      const fits = trail.getBoundingClientRect().width <= nav.getBoundingClientRect().width;
      nav.toggleAttribute("data-path-fits", fits);
      if (fits) nav.querySelector("details")?.removeAttribute("open");
    }

    const compactEditor = window.matchMedia("(max-width: 800px)");
    let actionLayout: { panel: Element; compact: boolean } | undefined;

    /**
     * На узком экране переносит кнопки заметки в меню, на широком возвращает их в шапку.
     */
    function syncEditorActions(): void {
      const actions = mainRegion.querySelector(".notebook__actions");
      const menu = actions?.querySelector("[data-note-menu]");
      const panel = menu?.querySelector("[data-note-menu-panel]");
      if (!actions || !menu || !panel) return;
      // Обновление содержимого заметки не должно сбрасывать открытое меню.
      if (actionLayout?.panel === panel && actionLayout.compact === compactEditor.matches) return;
      actionLayout = { panel, compact: compactEditor.matches };
      const source = compactEditor.matches ? actions : panel;
      const destination = compactEditor.matches ? panel : actions;
      const before = compactEditor.matches ? null : menu;
      for (const action of source.querySelectorAll(":scope > .icon-button")) {
        destination.insertBefore(action, before);
      }
      const favorite = destination.querySelector("[data-note-favorite]");
      const appearanceButton = compactEditor.matches
        ? panel.querySelector("[data-appearance-mobile]")
        : actions.querySelector("[data-note-appearance-menu]");
      if (favorite && appearanceButton) favorite.after(appearanceButton);
      setNoteMenu(!compactEditor.matches);
      appearance.close();
    }

    compactEditor.addEventListener("change", syncEditorActions, { signal: events.signal });

    /** Показывает затухание только с той стороны, где есть продолжение. */
    function syncScrollHints(): void {
      for (const area of page.querySelectorAll(".scroll-area")) {
        const content = area.firstElementChild;
        if (!content) continue;
        area.toggleAttribute("data-scroll-up", content.scrollTop > 1);
        area.toggleAttribute(
          "data-scroll-down",
          content.scrollTop + content.clientHeight < content.scrollHeight - 1
        );
      }
      const content = mainRegion.querySelector<HTMLElement>(".notebook__content");
      const toTop = mainRegion.querySelector<HTMLButtonElement>("[data-note-scroll-top]");
      if (content && toTop) {
        toTop.hidden = content.scrollTop < Math.max(320, content.clientHeight * 0.75);
      }
    }

    const scrollObserver = new ResizeObserver(syncScrollHints);
    page.addEventListener(
      "scroll",
      (event) => {
        if (event.target instanceof Element && event.target.matches(".scroll-area > *"))
          syncScrollHints();
      },
      { capture: true, signal: events.signal }
    );
    mainRegion.addEventListener(
      "toggle",
      (event) => {
        if (
          event.target instanceof HTMLDetailsElement &&
          event.target.matches("[data-appearance-colors]")
        )
          syncScrollHints();
      },
      { capture: true, signal: events.signal }
    );

    function observeScrollAreas(): void {
      scrollObserver.disconnect();
      for (const element of page.querySelectorAll(".scroll-area > *, .scroll-area > * > *")) {
        scrollObserver.observe(element);
      }
      syncScrollHints();
    }

    function observeBreadcrumbs(id = editor.noteId): void {
      observeScrollAreas();
      syncEditorActions();
      calendar.sync(id);
      pathObserver.disconnect();
      const trail = mainRegion.querySelector<HTMLElement>(".note-path__trail");
      const nav = trail?.closest<HTMLElement>(".notebook__nav");
      if (!nav || !trail) return;
      pathObserver.observe(nav);
      pathObserver.observe(trail);
      syncBreadcrumbWidth();
    }

    observeBreadcrumbs(openedNoteId || "");
    const list = mountNotesList({
      region: listRegion,
      onRender: () => {
        sidebarPopover.close();
        shareMenu.syncRole();
        observeScrollAreas();
      },
      get context() {
        return context;
      },
      getNoteId: () => editor.noteId,
      getTitle: () =>
        mainRegion.querySelector<HTMLElement>("[data-note-title]")?.textContent?.trim(),
    });
    const searchView = mountNotesSearch({
      input: search,
      box: searchBox,
      results: searchResults,
      setFilter: list.setFilter,
    });
    const tagPicker = createTagPicker({
      page,
      mainRegion,
      getNoteId: () => editor.noteId,
      isActive,
      onChange: () => editor.scheduleSave(),
      goToLogin,
      onOpenManager: searchView.hide,
    });
    noteActions.setSaveStatus("idle");
    const editor = createNoteEditor({
      page,
      mainRegion,
      noteId: openedNoteId,
      isActive,
      goToLogin,
      showToast,
      onSnapshot: queueSnapshot,
      getNoteTagIds: tagPicker.getTagIds,
      showTitleInList,
      onCreated: (id) => {
        if (window.location.pathname === "/notes/new")
          history.replaceState(null, "", "/notes/" + id);
        list.replaceDraft(id);
        calendar.sync(id);
      },
    });
    const canManageCollaboration = (id: string) => getNote(id)?.role === "owner";
    const collaboration = mountCollaborationDialog({
      canManage: canManageCollaboration,
      page,
      isActive,
      showToast,
      onUnauthorized: goToLogin,
    });
    const shareMenu = mountShareMenu({
      page,
      getRole: (id) => getNote(id)?.role,
      onCollaborate: (id) => collaboration?.open(id),
      onExportMarkdown: downloadMarkdown,
      onExportPdf: (id, title) => void handlePdfExport(id, title),
      showToast,
    });
    const destroyProfile = mountProfile(page, {
      onUnauthorized: goToLogin,
      onLogout: () => {
        logoutDialog.hidden = false;
      },
    });

    /**
     * Дожидается создания тега и сохраняет заметку перед уходом.
     *
     * @returns `false`, если сохранить не удалось.
     */
    async function finishEditing(): Promise<boolean> {
      await tagPicker.finish();
      const saved = await editor.beforeLeave();
      if (saved) applyPendingSnapshot(getNote(editor.noteId), true);
      return saved;
    }

    async function downloadMarkdown(id: string, title: string): Promise<void> {
      try {
        if (id === editor.noteId && getNote(id)?.role !== "viewer" && !(await finishEditing())) {
          if (isActive()) showToast("Не удалось сохранить правки. Скачивание не начато.", true);
          return;
        }
        if (!isActive()) return;
        const file = await api.exportMarkdown(id, events.signal);
        if (!isActive()) return;
        downloadNote(file, getNote(id)?.title ?? title, "md");
      } catch (error) {
        if (!isActive()) return;
        const status = error instanceof ApiError ? error.status : undefined;
        if (status === 401) {
          void goToLogin();
          return;
        }
        const message =
          status === 403 || status === 404
            ? "Заметка недоступна."
            : status === 422
              ? "Содержимое заметки не удалось преобразовать в Markdown."
              : "Не удалось скачать заметку. Попробуйте ещё раз.";
        showToast(message, true);
      }
    }
    const instance: NotesInstance = {
      path: context.path,
      editor,
      /** Идентификатор заметки, открытой в редакторе. */
      get noteId() {
        return editor.noteId;
      },
      /**
       * Меняет открытую заметку, не перемонтируя страницу.
       *
       * @param id Идентификатор заметки или `new` для черновика.
       */
      set noteId(id) {
        editor.noteId = id;
      },
      deleting: false,

      isDeletingChild: () => instance.deleting && childToDelete !== null,

      /**
       * Меняет раздел или открытую заметку внутри смонтированной страницы.
       *
       * @param next Новый маршрут.
       * @returns `false`, если состояние страницы требует полного перехода.
       */
      updateRoute(next) {
        if (
          (!next.params.id && next.path !== "/notes/all" && next.path !== "/notes/favorites") ||
          redirecting ||
          instance.deleting ||
          page.querySelector(".modal:not([hidden])")
        )
          return false;

        shareMenu.close();
        accessDialog.close();
        displayedAccessError = undefined;
        sidebarPopover.close();
        collaboration?.close();
        closeNoteSocket();
        context = next;
        instance.path = next.path;
        editor.clearSave();
        editor.noteId = next.params.id;
        noteActions.setSaveStatus("idle");
        searchView.clear();
        tagPicker.close();
        editor.resetSelection();
        setNoteMenu(!compactEditor.matches);
        const view = buildNotesView(context, editor.noteId);
        if (sidebarTitle) sidebarTitle.textContent = view.sectionTitle;
        for (const link of sectionLinks) {
          const active = view.sections.some(
            (section) => section.isActive && section.href === link.getAttribute("href")
          );
          link.classList.toggle("icon-button_active", active);
          if (active) link.setAttribute("aria-current", "page");
          else link.removeAttribute("aria-current");
        }
        const content = mainRegion.querySelector<HTMLElement>(".notebook__content");
        const nav = mainRegion.querySelector<HTMLElement>(".notebook__nav");

        if (
          editorRendered &&
          content &&
          nav &&
          view.hasNote &&
          !view.isLoading &&
          !view.isMainError
        ) {
          nav.innerHTML = Handlebars.partials["note-path"](view);
          content.innerHTML = Handlebars.partials["note-content"](view);
          content.scrollTop = 0;
          revealBlocks();
          appearance.sync(getNote(editor.noteId), editor.noteId === "new");
          syncNoteActions();
          shareMenu.syncRole();
          syncSubnoteAccess();
          editor.syncReadOnly();
          observeBreadcrumbs();
          focusPendingTitle();
        } else {
          editorRendered = false;
          mainKey = "";
          syncPage();
        }

        list.render();
        list.ensureDetails();
        syncNoteSocket();
        return true;
      },

      finishEditing,

      /** Снимает обработчики страницы и вложенных модулей. */
      dispose() {
        shareMenu.destroy();
        collaboration?.destroy();
        closeNoteSocket();
        remoteCursors.destroy();
        events.abort();
        scrollObserver.disconnect();
        pathObserver.disconnect();
        window.cancelAnimationFrame(frame);
        unsubscribeNotes();
        unsubscribeAuth();
        unsubscribeUi();
        unsubscribeProfileToast();
        list.destroy();
        searchView.destroy();
        tagPicker.destroy();
        editor.destroy();
        destroyProfile();
      },
    };
    mounted = instance;

    function closeNoteSocket(): void {
      selfConnectionId = undefined;
      pendingSnapshot = undefined;
      remoteCursors.clear();
      window.clearTimeout(cursorTimer);
      cursorTimer = undefined;
      noteSocket?.close();
      noteSocket = null;
      socketNoteId = undefined;
    }

    function sendCursor(): void {
      if (!isActive() || !noteSocket || socketNoteId !== editor.noteId) return;

      const version = getNote(editor.noteId)?.version;
      if (!version || editor.hasPendingChanges()) return;
      const selection = window.getSelection();
      if (!selection?.focusNode || selection.rangeCount === 0) return;
      const position = (node: Node, offset: number) => {
        const element = node instanceof Element ? node : node.parentElement;
        const text = element?.closest<HTMLElement>("[data-block-text]");
        const id = text?.closest<HTMLElement>("[data-block]")?.dataset.blockId;
        if (!text || !id || !mainRegion.contains(text)) return undefined;
        const range = document.createRange();
        range.selectNodeContents(text);
        range.setEnd(node, offset);
        return { block_id: id, offset: range.toString().length };
      };
      const focus = position(selection.focusNode, selection.focusOffset);
      if (!focus) return;
      const anchor =
        !selection.isCollapsed && selection.anchorNode
          ? position(selection.anchorNode, selection.anchorOffset)
          : undefined;
      noteSocket.sendCursor({ ...focus, version, ...(anchor ? { anchor, focus } : {}) });
    }

    function scheduleCursor(): void {
      if (cursorTimer !== undefined) return;

      cursorTimer = window.setTimeout(() => {
        cursorTimer = undefined;
        sendCursor();
      }, 100);
    }

    function canRefreshRemote(): boolean {
      const id = editor.noteId;
      const selection = window.getSelection();
      return (
        isActive() &&
        !redirecting &&
        !instance.deleting &&
        editorRendered &&
        !!id &&
        id !== "new" &&
        !!getNote(id)?.isLoaded &&
        authStore.getState().status === "authenticated" &&
        !editor.hasPendingChanges() &&
        !tagPicker.isBusy() &&
        !page.querySelector(".modal:not([hidden]), dialog[open]:not(.ai-chat)") &&
        !mainRegion.querySelector(
          '[data-note-title]:focus, [data-block-text]:focus, [data-structured]:focus-within, [data-tag-picker], [data-voice-input-toggle][aria-pressed="true"]'
        ) &&
        !(selection && !selection.isCollapsed && mainRegion.contains(selection.anchorNode))
      );
    }

    function renderRemoteContent(id: string): void {
      const content = mainRegion.querySelector<HTMLElement>(".notebook__content");
      const nav = mainRegion.querySelector<HTMLElement>(".notebook__nav");
      if (!content || !nav) return;

      const scrollTop = content.scrollTop;
      editor.resetSelection();
      const view = buildNotesView(context, id);
      content.innerHTML = Handlebars.partials["note-content"](view);
      revealBlocks(false);
      nav.innerHTML = Handlebars.partials["note-path"](view);
      content.scrollTop = scrollTop;
      scheduleCursor();
      editor.syncReadOnly();
      observeBreadcrumbs();
    }

    async function reloadConflictingNote(button: HTMLButtonElement): Promise<void> {
      const id = editor.noteId;
      const content = mainRegion.querySelector<HTMLElement>(".notebook__content");
      if (
        !id ||
        id === "new" ||
        !content ||
        button.disabled ||
        notesStore.getState().saveStatus !== "conflict"
      )
        return;

      if (!window.confirm("Загрузить версию с сервера? Несохранённые правки будут отброшены."))
        return;

      const current = () =>
        isActive() &&
        !redirecting &&
        button.isConnected &&
        editor.noteId === id &&
        notesStore.getState().saveStatus === "conflict";
      button.disabled = true;
      content.inert = true;

      try {
        const result = await noteActions.refreshNote(id, current);
        if (result === "deferred" || !current()) return;

        editor.clearSave();
        renderRemoteContent(id);
        noteActions.setSaveStatus("idle");
      } catch (error) {
        if (!current()) return;
        if (error instanceof ApiError && error.status === 401) void goToLogin();
        else showToast("Не удалось загрузить версию с сервера. Правки остались в редакторе.", true);
      } finally {
        content.inert = false;
        button.disabled = false;
      }
    }

    function showUnavailableNote(id: string, reason: "forbidden" | "missing"): void {
      closeNoteSocket();
      shareMenu.close();
      collaboration?.close();
      closeDeleteDialog();
      tagPicker.close();
      editor.escape();
      editor.clearSave();
      mainRegion.replaceChildren();
      editorRendered = false;
      mainKey = "";
      noteActions.forgetNote(id, reason);
      syncPage();
    }

    function syncAccessDialog(id: string | undefined, reason: string | null | undefined): void {
      if (!id || (reason !== "forbidden" && reason !== "missing")) {
        accessDialog.close();
        displayedAccessError = undefined;
        return;
      }
      const key = `${id}:${reason}`;
      if (displayedAccessError === key) return;
      displayedAccessError = key;
      accessDialog.querySelector("[data-note-access-title]")!.textContent =
        reason === "forbidden" ? "Нет доступа к заметке" : "Заметка недоступна";
      accessDialog.querySelector("#note-access-help")!.textContent =
        reason === "forbidden"
          ? "Проверьте, под каким аккаунтом вы вошли. Попросите владельца проверить вашу роль или выдать доступ по логину."
          : "Проверьте ссылку. Если заметка существует, попросите владельца проверить вашу роль или выдать вам доступ.";
      if (!accessDialog.open) accessDialog.showModal();
    }

    function queueSnapshot(value: unknown): void {
      const id = editor.noteId;
      if (!id || !isActive() || !isNoteSnapshot(value, id)) return;

      if (value.version <= Math.max(getNote(id)?.version ?? 0, pendingSnapshot?.version ?? 0)) {
        return;
      }

      pendingSnapshot = value;
      schedulePage();
    }

    function syncNoteSocket(): void {
      const id = editor.noteId;

      if (
        !isActive() ||
        authStore.getState().status !== "authenticated" ||
        !uiStore.getState().online ||
        !id ||
        id === "new" ||
        !getNote(id)?.isLoaded
      ) {
        closeNoteSocket();
        return;
      }

      if (socketNoteId === id) return;

      closeNoteSocket();
      socketNoteId = id;

      noteSocket = connectNoteSocket(id, {
        onOpen: () => {
          scheduleCursor();
        },
        onDisconnect: () => {
          selfConnectionId = undefined;
          remoteCursors.clear();
        },
        onMessage(message) {
          if (!isActive() || editor.noteId !== id) return;

          if (message.type === "access_changed") {
            const role = (message.payload as { role?: unknown } | null)?.role;
            if (role === "owner" || role === "editor" || role === "viewer") {
              if (
                role === "viewer" &&
                getNote(id)?.role !== "viewer" &&
                editor.hasPendingChanges()
              ) {
                noteActions.setSaveStatus("conflict");
              }
              noteActions.applyNoteRole(id, role);
              editor.syncReadOnly();
            }
            return;
          }

          if (message.type === "access_revoked" || message.type === "note_deleted") {
            if (
              message.type === "note_deleted" &&
              instance.deleting &&
              !childToDelete &&
              (!sidebarDeleteId || sidebarDeleteId === editor.noteId)
            )
              return;
            showUnavailableNote(id, message.type === "note_deleted" ? "missing" : "forbidden");
            return;
          }

          if (message.type === "note_snapshot" || message.type === "note_updated") {
            const snapshot = message.payload;
            if (!isNoteSnapshot(snapshot, id)) return;

            const current = getNote(id);
            if (snapshot.version < Math.max(current?.version ?? 0, pendingSnapshot?.version ?? 0)) {
              return;
            }

            const role = snapshot.role;
            if (role === "owner" || role === "editor" || role === "viewer") {
              if (role === "viewer" && current?.role !== "viewer" && editor.hasPendingChanges()) {
                noteActions.setSaveStatus("conflict");
              }
              noteActions.applyNoteRole(id, role);
              editor.syncReadOnly();
            }

            queueSnapshot(snapshot);
            return;
          }

          if (message.type === "presence") {
            const payload = message.payload as {
              self_connection_id?: string;
              participants?: unknown[];
            } | null;
            if (typeof payload?.self_connection_id === "string")
              selfConnectionId = payload.self_connection_id;
            remoteCursors.clear();
            if (Array.isArray(payload?.participants)) {
              for (const value of payload.participants) {
                const participant = value as {
                  connection_id?: unknown;
                  user_id?: unknown;
                  login?: unknown;
                  color?: unknown;
                  cursor?: unknown;
                } | null;
                if (
                  typeof participant?.connection_id !== "string" ||
                  participant.connection_id === selfConnectionId
                ) {
                  continue;
                }
                if (participant.cursor && typeof participant.cursor === "object") {
                  remoteCursors.update(participant.connection_id, {
                    ...participant.cursor,
                    user_name: participant.login,
                    color: participant.color,
                  });
                }
              }
            }
            scheduleCursor();
            return;
          }

          const connection = message.connection_id;
          if (!connection || connection === selfConnectionId) return;

          if (message.type === "cursor_move") remoteCursors.update(connection, message.payload);
          if (message.type === "user_joined") scheduleCursor();
          if (message.type === "user_left") remoteCursors.remove(connection);
        },
        onUnavailable(status) {
          if (!isActive() || editor.noteId !== id) return;
          remoteCursors.clear();

          if (status === 401) {
            void goToLogin();
            return;
          }

          showUnavailableNote(id, status === 403 ? "forbidden" : "missing");
        },
      });
    }

    function syncSubnoteAccess(): void {
      const state = notesStore.getState();
      const links = mainRegion.querySelectorAll<HTMLAnchorElement>("[data-child-note-id]");
      if (!links.length) return;

      const availableIds = new Set(state.notes.map((note) => note.id));
      for (const link of links) {
        const childId = link.dataset.childNoteId;
        if (!childId) continue;
        // Права на родительскую заметку не определяют доступ к её подзаметкам.
        const error = state.noteLoads[childId]?.error;
        const unavailable =
          error === "missing" || error === "forbidden" || !availableIds.has(childId);
        if (unavailable) {
          link.removeAttribute("href");
          link.removeAttribute("data-link");
          link.setAttribute("aria-disabled", "true");
          link.dataset.tooltip =
            error === "forbidden" ? "Нет доступа к подзаметке" : "Подзаметка недоступна";
        } else if (link.hasAttribute("aria-disabled")) {
          link.href = "/notes/" + encodeURIComponent(childId);
          link.setAttribute("data-link", "");
          link.removeAttribute("aria-disabled");
          delete link.dataset.tooltip;
        }
      }
    }

    /** Обновляет доступность действий черновика и состояние избранного. */
    function syncNoteActions(): void {
      const button = mainRegion.querySelector<HTMLButtonElement>("[data-note-favorite]");
      if (!button) return;
      const id = editor.noteId;
      const { favoriteIds, favoritesStatus, pendingFavoriteIds } = notesStore.getState();
      const saved = !!id && id !== "new";
      for (const action of mainRegion.querySelectorAll<HTMLButtonElement>(savedActionSelector)) {
        action.setAttribute("aria-disabled", String(!saved));
      }
      const pressed = saved && favoriteIds.includes(id);
      const retry = favoritesStatus === "error";
      button.disabled =
        saved && ((!retry && favoritesStatus !== "ready") || pendingFavoriteIds.includes(id));
      button.setAttribute("aria-disabled", String(!saved || button.disabled));
      button.setAttribute("aria-pressed", String(pressed));
      button.dataset.tooltip = !saved
        ? "Сначала сохраните заметку"
        : retry
          ? "Повторить загрузку избранного"
          : pressed
            ? "Убрать из избранного"
            : "Добавить в избранное";
      button.setAttribute("aria-label", retry && saved ? button.dataset.tooltip : "Избранное");
    }

    /**
     * Переключает избранное у открытой заметки.
     * Если список избранного не загрузился, сначала повторяет его загрузку.
     */
    async function toggleFavorite(id: string | undefined): Promise<void> {
      if (!id || id === "new") {
        showToast(draftMessage, true);
        return;
      }
      if (notesStore.getState().favoritesStatus === "error") {
        await noteActions.loadFavorites();
        if (isActive() && notesStore.getState().favoritesStatus === "error")
          showToast("Не удалось загрузить избранное", true);
        return;
      }
      try {
        await noteActions.toggleFavorite(id);
      } catch {
        if (isActive()) showToast("Не удалось изменить отметку избранного", true);
      }
    }

    /** Ключ состояния основной области до появления редактора. Совпадение позволяет сохранить её DOM. */
    function mainRenderKey(id: string | undefined): string {
      const state = notesStore.getState();
      const load = id ? state.noteLoads[id] : undefined;
      return [
        id,
        state.status === "ready",
        state.status === "error",
        state.loadError,
        getNote(id)?.isLoaded,
        load?.error,
        context.path === "/notes/favorites" ? state.favoritesStatus : "",
        context.path === "/notes/favorites" && state.favoriteIds.length > 0,
      ].join(":");
    }

    /** Совмещает галочки с DOM черновика до смены версии заметки в Store. */
    function applyPendingSnapshot(note: ReadonlyState<Note> | null, leaving = false): void {
      const snapshot = pendingSnapshot;
      if (!snapshot || !note || snapshot.id !== editor.noteId || snapshot.id !== note.id) return;

      if (snapshot.version <= (note.version ?? 0)) {
        pendingSnapshot = undefined;
        return;
      }
      if (editor.isSaving() || instance.deleting) return;

      const sameMetadata =
        note.title === snapshot.title &&
        note.parentId === (snapshot.parent_note_id ?? null) &&
        note.tags.length === snapshot.tags.length &&
        note.tags.every((tag, index) => {
          const next = snapshot.tags[index];
          return tag.id === next.id && tag.name === next.name && tag.color === next.color;
        });

      const changes =
        sameMetadata && snapshot.order_version === undefined
          ? getChecklistChanges(note.blocks, snapshot.blocks)
          : null;

      const content = mainRegion.querySelector<HTMLElement>(".notebook__content");
      let patched = false;

      if (editorRendered && !changes && !leaving) {
        const canRefresh = canRefreshRemote();
        if (
          !canRefresh &&
          (!sameMetadata ||
            editor.hasPendingChanges() ||
            tagPicker.isBusy() ||
            page.querySelector(".modal:not([hidden]), dialog[open]:not(.ai-chat)") ||
            mainRegion.querySelector('[data-voice-input-toggle][aria-pressed="true"]'))
        ) {
          return;
        }

        // При подтверждении автосохранения размер уже применён в DOM.
        // Сверяем блоки до полной перерисовки, чтобы не загружать изображения заново.
        patched = sameMetadata && editor.patchRemoteBlocks(snapshot.blocks);
        if (!patched && !canRefresh) return;
      }

      pendingSnapshot = undefined;

      if (editorRendered && changes?.size) {
        for (const block of mainRegion.querySelectorAll<HTMLElement>("[data-block-id]")) {
          const checked = changes.get(block.dataset.blockId ?? "");
          if (checked === undefined) continue;
          const check = block.querySelector<HTMLInputElement>("[data-block-check]");
          if (check) check.checked = checked;
        }
      }

      noteActions.receiveNoteSnapshot(snapshot);
      editor.syncOperationBase();

      if (editorRendered && !changes && !patched && content) {
        renderRemoteContent(snapshot.id);
      } else if (!editorRendered) {
        mainKey = "";
      } else if (patched) {
        observeBreadcrumbs();
      }
    }

    /**
     * Реагирует на store: уводит на логин, подставляет приветственную заметку
     * и рисует редактор, пока он ещё не смонтирован.
     */
    function syncPage(): void {
      if (!isActive() || redirecting) return;
      const state = notesStore.getState();
      if (
        authStore.getState().status === "unauthenticated" ||
        state.status === "unauthorized" ||
        Object.values(state.noteLoads).some((load) => load.error === "unauthorized")
      ) {
        void goToLogin();
        return;
      }

      const openedId = noteIdFor(context);
      if (openedId && !instance.noteId) {
        instance.noteId = openedId;
        history.replaceState(null, "", "/notes/" + openedId);
        list.render();
      }

      const id = instance.noteId;
      applyPendingSnapshot(getNote(id));
      const note = getNote(id);
      const load = id ? state.noteLoads[id] : undefined;
      if (!editorRendered) {
        const key = mainRenderKey(id);
        if (key !== mainKey) {
          mainKey = key;
          editor.resetSelection();
          mainRegion.innerHTML = Handlebars.partials["notes-main"](buildNotesView(context, id));
          editor.syncVoiceInput();
          observeBreadcrumbs();
          revealBlocks();
          editorRendered = mainRegion.querySelector("[data-note-title]") !== null;
          focusPendingTitle();
        }
      }
      syncAccessDialog(id, load?.error);

      appearance.sync(note, editor.noteId === "new");
      syncNoteActions();
      shareMenu.syncRole();
      syncSubnoteAccess();
      editor.syncReadOnly();
      if (getNote(id)?.role === "viewer") tagPicker.close();

      syncNoteSocket();
      scheduleCursor();
      if (
        state.status === "ready" &&
        id &&
        id !== "new" &&
        !note?.isLoaded &&
        (!load || load.status === "ready") &&
        !instance.deleting
      )
        void noteActions.loadNote(id);
    }

    /** Откладывает синхронизацию страницы на следующий кадр. */
    function schedulePage(): void {
      if (frame || !isActive()) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        syncPage();
      });
    }

    const unsubscribeNotes = notesStore.subscribe(schedulePage);
    const unsubscribeAuth = authStore.subscribe(schedulePage);

    /** Повторяет загрузку списка, открытой заметки и догрузку для поиска. */
    function retryLoad(): void {
      void noteActions.loadFavorites();
      const state = notesStore.getState();
      if (state.status !== "ready" || state.loadError) void noteActions.loadNotes({ retry: true });
      if (instance.noteId && instance.noteId !== "new")
        void noteActions.loadNote(instance.noteId, { retry: true });
      list.ensureDetails(true);
      searchView.ensureDetails(true);
    }

    /** После возвращения сети прячет тост, досохраняет заметку и повторяет загрузку. */
    function onOnline(): void {
      hideToast();
      void editor.retrySave();
      retryLoad();
    }
    let online = uiStore.getState().online;

    /** Показывает тост из UiStore и реагирует на потерю или появление сети. */
    function renderUi(): void {
      const ui = uiStore.getState();
      if (online !== ui.online) {
        online = ui.online;
        syncNoteSocket();
        if (online) onOnline();
        else onOffline();
      }
      const state = uiStore.getState().toast;
      const label = toast.querySelector<HTMLElement>("[data-toast-text]");
      if (label) label.textContent = state?.message ?? "";
      toast.hidden = state === null;
      toast.classList.toggle("toast_error", state?.isError ?? false);
    }

    const profileToastSlot = page.querySelector<HTMLElement>("[data-profile-toast-slot]");
    const unsubscribeProfileToast = profileStore.subscribe(() => {
      const container = profileStore.getState().open ? (profileToastSlot ?? page) : page;
      if (toast.parentElement !== container) container.append(toast);
    });
    const unsubscribeUi = uiStore.subscribe(renderUi);
    const hoverActions = window.matchMedia("(hover: hover) and (pointer: fine)");
    mainRegion.addEventListener(
      "click",
      (event) => {
        if (compactEditor.matches || !(event.target instanceof Element)) return;
        const action = event.target.closest(
          ".notebook__actions > .icon-button, .notebook__actions [data-appearance-toggle]"
        );
        if (action && !action.matches(":disabled, [aria-disabled=true]")) setNoteMenu(true);
      },
      { capture: true, signal: events.signal }
    );
    mainRegion.addEventListener(
      "pointerover",
      (event) => {
        if (compactEditor.matches || !hoverActions.matches || event.pointerType !== "mouse") return;
        if (!(event.target instanceof Element)) return;
        const toggle = event.target.closest("[data-note-menu-toggle]");
        toggle?.closest(".notebook__actions")?.classList.add("actions-preview");
      },
      { signal: events.signal }
    );
    mainRegion.addEventListener(
      "pointerout",
      (event) => {
        if (!(event.target instanceof Element)) return;
        const actions = event.target.closest(".notebook__actions");
        if (event.relatedTarget instanceof Node && actions?.contains(event.relatedTarget)) return;
        actions?.classList.remove("actions-preview");
      },
      { signal: events.signal }
    );
    page.addEventListener("click", onPageClick, { signal: events.signal });
    markdownInput.addEventListener("change", () => void importMarkdown(), {
      signal: events.signal,
    });
    page.addEventListener("focusout", schedulePage, { signal: events.signal });
    document.addEventListener("selectionchange", scheduleCursor, { signal: events.signal });
    mainRegion.addEventListener("input", scheduleCursor, { signal: events.signal });

    document.addEventListener(
      "pointerdown",
      (event) => {
        const path = page.querySelector<HTMLDetailsElement>(".note-path__details[open]");
        if (path && event.target instanceof Node && !path.contains(event.target)) path.open = false;
      },
      { signal: events.signal }
    );

    page.addEventListener("keydown", onPageKeyDown, { signal: events.signal });
    renderUi();
    if (pendingToast) {
      showToast(pendingToast.text, pendingToast.error);
      pendingToast = undefined;
    }

    if (!online) onOffline();
    syncPage();
    revealBlocks();
    focusPendingTitle();
    list.ensureDetails();
    void noteActions.loadNotes();
    void noteActions.loadFavorites();
    void tagActions.loadTags().catch((error) => {
      if (isActive() && error instanceof ApiError && error.status === 401) void goToLogin();
    });

    /**
     * Сбрасывает сессию и открывает `/login` без новой записи в истории.
     */
    async function goToLogin(): Promise<void> {
      if (!isActive() || redirecting) return;

      redirecting = true;
      rememberNotePath(editor.noteId ? `/notes/${editor.noteId}` : "");

      if (authStore.getState().status !== "unauthenticated") {
        authActions.resetAuth("unauthenticated");
      }

      history.replaceState(null, "", "/login");
      await router();
    }

    /**
     * Ставит фокус в заголовок заметки.
     */
    function focusTitle(): void {
      mainRegion.querySelector<HTMLElement>("[data-note-title]")?.focus();
    }

    /**
     * Фокусирует заголовок, если новую заметку только что создали.
     */
    function focusPendingTitle(): void {
      if (
        pendingFocusNoteId !== null &&
        pendingFocusNoteId === instance.noteId &&
        mainRegion.querySelector("[data-note-title]")
      ) {
        pendingFocusNoteId = null;
        focusTitle();
      }
    }

    /** Закрывает модалку подтверждения выхода. */
    function closeLogoutDialog(): void {
      logoutDialog.hidden = true;
    }

    /** Вызывает API logout и переводит пользователя на страницу входа. */
    async function logOut(button: HTMLButtonElement): Promise<void> {
      button.disabled = true;
      if (!(await finishEditing())) {
        button.disabled = false;
        showToast(
          "Не удалось сохранить заметку. Повторите выход после восстановления связи.",
          true
        );
        return;
      }
      await authActions.logOut().catch(() => null);
    }

    /**
     * Открывает или закрывает меню действий заметки.
     *
     * @param open Меню должно быть видно.
     */
    function setNoteMenu(open: boolean): void {
      const button = mainRegion.querySelector<HTMLElement>("[data-note-menu-toggle]");
      const panel = mainRegion.querySelector<HTMLElement>("[data-note-menu-panel]");
      if (!button || !panel) {
        return;
      }
      panel.hidden = !open || !compactEditor.matches;
      const actions = button.closest(".notebook__actions");
      actions?.classList.toggle("actions-open", open);
      actions?.classList.remove("actions-preview");
      if (!open) panel.querySelector("details[open]")?.removeAttribute("open");
      button.classList.toggle("icon-button_active", open);
      button.setAttribute("aria-expanded", String(open));
    }

    /**
     * Показывает подтверждение удаления заметки.
     */
    function openDeleteDialog(
      childId: string | null = null,
      sidebarId: string | null = null
    ): void {
      if (instance.deleting) return;

      childToDelete = childId;
      sidebarDeleteId = sidebarId;
      if (compactEditor.matches) setNoteMenu(false);

      const targetId = sidebarId ?? childId ?? instance.noteId;
      const note = notesStore.getState().notes.find((item) => item.id === targetId);
      const title = note?.title || "Без названия";

      const message = deleteDialog.querySelector<HTMLElement>("[data-delete-message]");
      if (message) {
        message.textContent = childId
          ? `Удалить вложенную заметку «${title}»?`
          : `Удалить заметку «${title}»?`;
      }

      const error = deleteDialog.querySelector<HTMLElement>("[data-delete-error]");
      if (error) error.hidden = true;

      deleteDialog.hidden = false;
      deleteDialog.querySelector<HTMLButtonElement>("[data-delete-cancel]")?.focus();
    }

    /**
     * Прячет подтверждение удаления.
     */
    function closeDeleteDialog(): void {
      if (instance.deleting) return;

      deleteDialog.hidden = true;
      childToDelete = null;
      sidebarDeleteId = null;
    }

    /**
     * Блокирует кнопки удаления, пока запрос не завершился.
     *
     * @param deleting Удаление идёт.
     */
    function setDeleting(deleting: boolean): void {
      instance.deleting = deleting;
      for (const button of deleteDialog.querySelectorAll<HTMLButtonElement>("button")) {
        button.disabled = deleting;
      }
      deleteDialog
        .querySelector("[data-delete]")
        ?.classList.toggle("modal__button_loading", deleting);
    }

    function openSidebarActions(button: HTMLElement): void {
      if (shareMenu.isAnchor(button)) {
        shareMenu.close(true);
        return;
      }
      if (sidebarPopover.isAnchor(button)) {
        sidebarPopover.close(true);
        return;
      }
      const id = button.dataset.sidebarNoteActions;
      const href = button.dataset.noteHref;
      const note = getNote(id);
      if (!id || !href || !note || id === "new") return;
      sidebarTarget = { id, href, button };
      const { favoriteIds, favoritesStatus, pendingFavoriteIds } = notesStore.getState();
      sidebarActions.querySelector("[data-sidebar-favorite-label]")!.textContent =
        favoriteIds.includes(id) ? "Из избранного" : "В избранное";
      sidebarActions.querySelector<HTMLButtonElement>(
        '[data-sidebar-action="favorite"]'
      )!.disabled = favoritesStatus === "loading" || pendingFavoriteIds.includes(id);
      sidebarActions.querySelector<HTMLButtonElement>('[data-sidebar-action="subnote"]')!.disabled =
        note.role === "viewer";
      sidebarActions.querySelector<HTMLButtonElement>('[data-sidebar-action="delete"]')!.disabled =
        note.role === "viewer" || note.role === "editor";
      sidebarPopover.open(button);
    }

    async function appendSidebarSubnote(id: string, href: string): Promise<void> {
      closeMobileSidebar();
      if (editor.noteId !== id) await navigate(href);
      if (!isActive() || editor.noteId !== id) return;
      if (!getNote(id)?.isLoaded) await noteActions.loadNote(id);
      if (!isActive() || editor.noteId !== id || !getNote(id)?.isLoaded) return;
      syncPage();
      editor.appendSubnote();
    }

    function runSidebarAction(action: string): void {
      if (!sidebarTarget) return;
      const { id, href, button } = sidebarTarget;
      const note = getNote(id);
      sidebarPopover.close(true);
      sidebarTarget = undefined;
      if (!note) return;
      switch (action) {
        case "subnote":
          if (note.role !== "viewer") {
            void appendSidebarSubnote(id, href).catch(() => {
              if (isActive()) showToast("Не удалось открыть родительскую заметку", true);
            });
          }
          break;
        case "favorite":
          void toggleFavorite(id);
          break;
        case "calendar":
          closeMobileSidebar();
          calendar.openSchedule(id);
          break;
        case "share":
          shareMenu.open(button, id, note.title || "Без названия");
          break;
        case "delete": {
          if (note.role === "editor" || note.role === "viewer") return;
          closeMobileSidebar();
          const isLinkedChild = Array.from(
            mainRegion.querySelectorAll<HTMLElement>("[data-child-note-id]")
          ).some((link) => link.dataset.childNoteId === id);
          openDeleteDialog(isLinkedChild ? id : null, id);
          break;
        }
      }
    }

    /**
     * Пишет ошибку удаления в диалог.
     *
     * @param message Текст для пользователя.
     */
    function showDeleteError(message: string): void {
      const error = deleteDialog.querySelector<HTMLElement>("[data-delete-error]");
      if (error) {
        error.textContent = message;
        error.hidden = false;
      }
    }

    /**
     * Удаляет открытую заметку и возвращает к списку.
     */
    async function deleteNote(): Promise<void> {
      const childId = childToDelete;
      const id = sidebarDeleteId ?? childId ?? instance.noteId;
      const parentId = getNote(id)?.parentId ?? (childId ? editor.noteId : undefined);
      if (instance.deleting || (!childId && !sidebarDeleteId && getNote(id)?.role === "viewer")) {
        return;
      }
      setDeleting(true);
      const affectsOpenParent = !!childId || (!!parentId && parentId === editor.noteId);
      const backgroundDelete = !!sidebarDeleteId && id !== instance.noteId && !affectsOpenParent;
      if (!backgroundDelete && !(await finishEditing())) {
        setDeleting(false);
        showDeleteError("Не удалось сохранить последние изменения. Повторите попытку.");
        return;
      }
      if (mounted !== instance) {
        return;
      }

      const index = notesStore.getState().notes.findIndex((note) => note.id === id);
      try {
        if (id && id !== "new") {
          await noteActions.deleteNote(id);
        }
      } catch (error) {
        if (mounted !== instance) {
          return;
        }
        if (error instanceof ApiError && error.status === 401) {
          await goToLogin();
          return;
        }
        if (!(error instanceof ApiError && error.status === 404)) {
          setDeleting(false);
          showDeleteError(
            error instanceof ApiError ? error.message : "Не удалось связаться с сервером"
          );
          return;
        }
      }

      let linkRemoved = true;
      if (affectsOpenParent && id && isActive() && editor.noteId === parentId) {
        let changed = false;
        const links = mainRegion.querySelectorAll<HTMLElement>("[data-child-note-id]");
        for (const link of links) {
          const block = link.closest<HTMLElement>("[data-block]");
          if (link.dataset.childNoteId !== id || !block) continue;
          block.remove();
          changed = true;
        }
        if (changed) {
          editor.scheduleSave();
          linkRemoved = await finishEditing();
        }
      } else if (parentId && id) {
        try {
          await noteActions.removeSubnoteLink(parentId, id);
        } catch {
          linkRemoved = false;
        }
      }

      if (!isActive()) return;
      const message = linkRemoved
        ? parentId || childId
          ? "Подзаметка удалена"
          : "Заметка удалена"
        : "Подзаметка удалена, но ссылку в родительской заметке не удалось убрать";
      if (backgroundDelete || affectsOpenParent) {
        setDeleting(false);
        closeDeleteDialog();
        showToast(message, !linkRemoved);
        return;
      }

      editor.clearSave();

      let next: ReadonlyState<Note> | undefined;
      if (id && index !== -1) {
        next = notesStore.getState().notes[index] ?? notesStore.getState().notes[index - 1];
      }

      if (mounted !== instance) {
        return;
      }

      pendingToast = { text: message, error: !linkRemoved };
      history.replaceState(null, "", next ? "/notes/" + next.id : "/notes");
      await router();
    }

    /**
     * Показывает тост страницы заметок.
     *
     * @param text Текст.
     * @param isError Красить тост как ошибку.
     */
    function showToast(text: string, isError = false): void {
      uiActions.showToast(text, isError);
    }

    /**
     * Сразу прячет тост страницы заметок.
     */
    function hideToast(): void {
      uiActions.hideToast();
    }

    /** Сохраняет изменения заметки, запрашивает PDF и запускает скачивание. */
    async function handlePdfExport(id: string, title: string): Promise<void> {
      if (compactEditor.matches) setNoteMenu(false);

      if (isExportingPdf) {
        showToast("PDF уже формируется");
        return;
      }

      isExportingPdf = true;

      try {
        showToast("Подготавливаем PDF…");

        if (id === editor.noteId) {
          await tagPicker.finish();

          if (!isActive() || editor.noteId !== id) return;

          const saved = await editor.saveBeforeExport();

          if (!isActive() || editor.noteId !== id) return;

          if (!saved) {
            showToast("Не удалось сохранить заметку перед экспортом", true);
            return;
          }
        }

        const pdf = await api.exportNotePdf(id, events.signal);

        if (!isActive()) return;

        downloadNote(pdf, title, "pdf");
        showToast("Скачивание PDF началось");
      } catch (error) {
        if (!isActive() || events.signal.aborted) return;

        const message =
          error instanceof ApiError ? error.message : "Не удалось экспортировать заметку в PDF";

        showToast(message, true);
      } finally {
        isExportingPdf = false;
      }
    }

    /**
     * Открывает пустую заметку с локальным id `new`.
     */
    function openDraft(): void {
      if (instance.noteId === "new") {
        focusTitle();
        return;
      }
      pendingFocusNoteId = "new";
      void navigate("/notes/" + "new");
    }

    async function importMarkdown(): Promise<void> {
      const file = markdownInput.files?.[0];
      markdownInput.value = "";
      if (!file || importingMarkdown) return;
      if (!/\.md$/i.test(file.name)) {
        showToast(markdownImportError(415), true);
        return;
      }
      if (file.size > 1024 * 1024) {
        showToast(markdownImportError(413), true);
        return;
      }
      const startPath = instance.path;
      importingMarkdown = true;
      importButton.disabled = true;
      importButton.setAttribute("aria-busy", "true");
      importButton.setAttribute("aria-label", "Импортируем…");
      markdownStatus.textContent = "Импортируем Markdown…";
      try {
        if (!(await finishEditing())) {
          if (isActive()) showToast("Не удалось сохранить текущую заметку. Импорт не начат.", true);
          return;
        }
        if (!isActive() || instance.path !== startPath) return;
        const { id, warnings } = await api.importMarkdown(file, events.signal);
        if (!isActive()) return;
        void noteActions.loadNotes({ retry: true });
        if (instance.path !== startPath) return;
        const path = `/notes/${id}`;
        await navigate(path);
        if (window.location.pathname === path && warnings.length) {
          uiActions.showToast(markdownImportWarning(warnings), false, 12_000);
        }
      } catch (error) {
        if (!isActive()) return;
        if (error instanceof ApiError && error.status === 401) {
          void goToLogin();
          return;
        }
        showToast(markdownImportError(error instanceof ApiError ? error.status : undefined), true);
      } finally {
        importingMarkdown = false;
        if (isActive()) {
          importButton.disabled = false;
          importButton.removeAttribute("aria-busy");
          importButton.setAttribute("aria-label", "Импортировать Markdown");
          markdownStatus.textContent = "";
        }
      }
    }

    /**
     * Обновляет заголовок карточки в списке, не перерисовывая редактор.
     *
     * @param title Новый заголовок. Пустой показывается как «Без названия».
     */
    function showTitleInList(title: string): void {
      const text = title || "Без названия";
      list.updateTitle(title);

      mainRegion.querySelectorAll<HTMLElement>("[data-current-crumb]").forEach((crumb) => {
        crumb.textContent = text;
      });
    }

    /**
     * Клики по списку, тегам, меню заметки и кнопкам страницы.
     *
     * @param event Клик на странице заметок.
     */
    function onPageClick(event: MouseEvent): void {
      const target = event.target;

      if (!(target instanceof Element)) {
        return;
      }

      if ((!editor.noteId || editor.noteId === "new") && target.closest(savedActionSelector)) {
        if (compactEditor.matches) setNoteMenu(false);
        showToast(draftMessage, true);
        return;
      }

      if (appearance.handleClick(target)) {
        if (compactEditor.matches) setNoteMenu(false);
        shareMenu.close();
        return;
      }

      const rowActions = target.closest<HTMLElement>("[data-sidebar-note-actions]");
      if (rowActions) {
        openSidebarActions(rowActions);
        return;
      }

      if (sidebarActions.contains(target)) {
        const action = target.closest<HTMLElement>("[data-sidebar-action]")?.dataset.sidebarAction;
        if (action) runSidebarAction(action);
        return;
      }

      const reload = target.closest<HTMLButtonElement>("[data-note-reload]");
      if (reload) {
        void reloadConflictingNote(reload);
        return;
      }

      const removeSubnote = target.closest<HTMLButtonElement>("[data-subnote-remove]");
      const childId = removeSubnote?.dataset.subnoteRemove;

      const viewer = getNote(editor.noteId)?.role === "viewer";
      if (childId) {
        if (!viewer) openDeleteDialog(childId);
        return;
      }

      if (target.closest("[data-note-menu-panel] button")) setNoteMenu(false);
      if (editor.handleClick(target)) return;
      if (
        ((!viewer || !target.closest("[data-note-tags-root]")) && tagPicker.handleClick(target)) ||
        list.handleClick(target) ||
        searchView.handleClick(target)
      )
        return;

      if (compactEditor.matches && !target.closest("[data-note-menu]")) {
        setNoteMenu(false);
      }

      if (target.closest("[data-note-favorite]")) {
        void toggleFavorite(editor.noteId);
        return;
      }

      const shareButton = target.closest<HTMLElement>("[data-share-open]");
      if (shareButton) {
        const anchor = shareButton.closest("[data-note-menu-panel]")
          ? (mainRegion.querySelector<HTMLElement>("[data-note-menu-toggle]") ?? shareButton)
          : shareButton;
        shareMenu.open(
          anchor,
          editor.noteId,
          mainRegion.querySelector("[data-note-title]")?.textContent?.trim() || "Без названия"
        );
        return;
      }

      const noteMenuToggle = target.closest<HTMLElement>("[data-note-menu-toggle]");
      if (noteMenuToggle) {
        if (shareMenu.isAnchor(noteMenuToggle)) {
          shareMenu.close(true);
          return;
        }
        setNoteMenu(noteMenuToggle.getAttribute("aria-expanded") !== "true");
        return;
      }

      if (target.closest("[data-delete-open]")) {
        if (!viewer) openDeleteDialog();
        return;
      }

      if (target.closest("[data-delete-cancel]") || target === deleteDialog) {
        closeDeleteDialog();
        return;
      }

      if (target.closest("[data-delete]")) {
        void deleteNote();
        return;
      }

      if (target.closest("[data-toast-close]")) {
        hideToast();
        return;
      }

      if (target.closest("[data-retry]")) {
        if (accessDialog.contains(target)) {
          accessDialog.close();
          displayedAccessError = undefined;
        }
        retryLoad();
        return;
      }

      if (target === accessDialog || target.closest("[data-note-access-close]")) {
        accessDialog.close();
        return;
      }

      if (target.closest("[data-note-scroll-top]")) {
        const content = mainRegion.querySelector<HTMLElement>(".notebook__content");
        content?.focus({ preventScroll: true });
        content?.scrollTo({
          top: 0,
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "instant"
            : "smooth",
        });
        return;
      }

      if (target.closest("[data-logout-open]")) {
        logoutDialog.hidden = false;
        return;
      }

      if (target.closest("[data-logout-cancel]") || target === logoutDialog) {
        closeLogoutDialog();
        return;
      }

      if (target.closest("[data-import-markdown]")) {
        if (!importingMarkdown) markdownInput.click();
        return;
      }
      const newNoteButton = target.closest<HTMLButtonElement>("[data-new-note]");
      if (newNoteButton) {
        openDraft();
        return;
      }
      const logoutButton = target.closest<HTMLButtonElement>("[data-logout]");
      if (logoutButton) {
        void logOut(logoutButton);
        return;
      }
    }

    /**
     * По Escape закрывает поиск, меню заметки, меню блоков и тегов, диалоги выхода и удаления,
     * останавливает голосовой ввод.
     */
    function onPageKeyDown(event: KeyboardEvent): void {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        page.querySelector("dialog[open]:not(.ai-chat)")
      ) {
        return;
      }
      if (sidebarPopover.isOpen()) {
        event.preventDefault();
        sidebarPopover.close(true);
        return;
      }
      if (shareMenu.isOpen()) {
        event.preventDefault();
        shareMenu.close(true);
        return;
      }

      if (closeMobileSidebar()) {
        event.preventDefault();
        return;
      }

      if (appearance.close(true)) {
        event.preventDefault();
        return;
      }

      const path = page.querySelector<HTMLDetailsElement>(".note-path__details[open]");
      if (path) {
        path.open = false;
        path.querySelector("summary")?.focus();
        return;
      }
      editor.escape();
      searchView.hide();
      closeLogoutDialog();
      setNoteMenu(false);
      closeDeleteDialog();
      tagPicker.close();
    }

    /**
     * Показывает тост «Потеря соединения».
     */
    function onOffline(): void {
      uiActions.showToast("Потеря соединения", true, 0);
    }
  }

  /**
   * Адрес, который нужно вернуть в историю, если пользователь ушёл с черновика или профиля.
   *
   * @returns Путь открытой заметки или раздела.
   */
  getUrl(): string {
    if (mounted && isFavoritesPath(mounted.path)) return mounted.path;
    return mounted?.noteId ? "/notes/" + mounted.noteId : (mounted?.path ?? "/notes");
  }

  /**
   * Сохраняет открытую заметку перед уходом с маршрута.
   *
   * @returns `false`, если сохранить не удалось и переход стоит отменить.
   */
  async beforeLeave(): Promise<boolean> {
    const leaving = mounted;
    if (!leaving || authStore.getState().status !== "authenticated") return true;
    if (leaving.isDeletingChild()) return false;
    const saved = await leaving.finishEditing();
    if (!saved && mounted === leaving)
      uiActions.showToast("Не удалось сохранить заметку. Правки остались в редакторе.", true);
    return saved;
  }

  /** Снимает обработчики страницы и скрывает тост. */
  async destroy(): Promise<void> {
    const leaving = mounted;
    if (!leaving) return;
    mounted = null;
    leaving.dispose();
    uiActions.hideToast();
  }
}
