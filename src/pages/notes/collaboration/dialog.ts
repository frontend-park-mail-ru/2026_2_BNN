import { api, ApiError, type NoteCollaborator } from "@/api";

/**
 * Диалог участников: список, приглашение по логину и смена роли.
 * Открыть его может только владелец.
 *
 * @param options Страница, id заметки и колбэки доступа.
 * @returns Команды диалога или `null`, если в разметке нет нужных узлов.
 */
export function mountCollaborationDialog(options: {
  page: HTMLElement;
  getNoteId: () => string | undefined;
  canManage: () => boolean;
  isActive: () => boolean;
  showToast: (message: string, isError?: boolean) => void;
  onUnauthorized: () => Promise<void>;
}) {
  const dialog = options.page.querySelector<HTMLDialogElement>("[data-collaboration-dialog]");
  const form = dialog?.querySelector<HTMLFormElement>("[data-collaboration-form]");
  const input = dialog?.querySelector<HTMLInputElement>("[data-collaboration-login]");
  const submit = dialog?.querySelector<HTMLButtonElement>("[data-collaboration-submit]");
  const roleSelect = dialog?.querySelector<HTMLSelectElement>("[data-collaboration-role]");
  const errorLabel = dialog?.querySelector<HTMLElement>("[data-collaboration-error]");
  const link = dialog?.querySelector<HTMLAnchorElement>("[data-collaboration-link]");

  const members = dialog?.querySelector<HTMLUListElement>("[data-collaboration-members]");
  const membersStatus = dialog?.querySelector<HTMLElement>("[data-collaboration-members-status]");
  const retry = dialog?.querySelector<HTMLButtonElement>("[data-collaboration-members-retry]");
  const row = dialog?.querySelector<HTMLTemplateElement>("[data-collaboration-member]");

  if (
    !dialog ||
    !form ||
    !input ||
    !submit ||
    !roleSelect ||
    !errorLabel ||
    !link ||
    !members ||
    !membersStatus ||
    !retry ||
    !row
  )
    return null;

  const events = new AbortController();
  let pending = false;
  let version = 0;
  let listRequest = 0;
  let openedNoteId: string | undefined;

  const showError = (message: string): void => {
    errorLabel.textContent = message;
    errorLabel.hidden = !message;
  };

  const close = (): void => {
    version += 1;
    dialog.close();
  };

  const isCurrent = (id: string, requestVersion: number): boolean =>
    options.isActive() &&
    options.canManage() &&
    dialog.open &&
    version === requestVersion &&
    options.getNoteId() === id;

  const renderMembers = (items: NoteCollaborator[]): void => {
    const content = document.createDocumentFragment();
    for (const item of items) {
      const fragment = row.content.cloneNode(true) as DocumentFragment;
      const avatar = fragment.querySelector<HTMLImageElement>("[data-member-avatar]")!;
      avatar.src = api.avatarUrl(item.avatar_url) || "/assets/images/avatar-default.svg";
      fragment.querySelector<HTMLElement>("[data-member-login]")!.textContent = item.login;
      const select = fragment.querySelector<HTMLSelectElement>("[data-member-role]")!;
      select.value = item.role;
      select.dataset.role = item.role;
      select.dataset.login = item.login;
      select.dataset.userId = item.user_id;
      select.setAttribute("aria-label", `Доступ пользователя ${item.login}`);
      content.append(fragment);
    }
    members.replaceChildren(content);
  };

  const loadMembers = async (id: string): Promise<void> => {
    const requestVersion = version;
    const request = ++listRequest;
    const current = () => isCurrent(id, requestVersion) && request === listRequest;

    retry.hidden = true;
    membersStatus.hidden = false;
    membersStatus.textContent = "Загружаем участников…";

    try {
      const items = await api.getCollaborators(id);
      if (!current()) return;
      renderMembers(items);
      membersStatus.hidden = items.length > 0;
      membersStatus.textContent = items.length ? "" : "Пригласите друзей для совместной работы!";
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiError && error.status === 401) {
        void options.onUnauthorized();
        return;
      }
      membersStatus.textContent = "Не удалось загрузить участников";
      retry.hidden = false;
    }
  };

  const changeAccess = async (select: HTMLSelectElement): Promise<void> => {
    const id = openedNoteId;
    const requestVersion = version;
    const { role, login, userId } = select.dataset;
    const action = select.value;
    if (!id || !role || !login || !userId) return;
    select.value = role;
    if (pending || !isCurrent(id, requestVersion) || action === role) return;
    if (action === "remove" && !window.confirm(`Отозвать доступ у ${login}?`)) return;
    if (action !== "remove" && action !== "viewer" && action !== "editor") return;

    pending = true;
    select.disabled = true;
    showError("");
    try {
      if (action === "remove") await api.removeCollaborator(id, userId);
      else await api.addCollaborator(id, login, action);

      if (!isCurrent(id, requestVersion)) return;
      if (action === "remove") select.closest("li")?.remove();
      else {
        select.dataset.role = action;
        select.value = action;
      }
      await loadMembers(id);
    } catch (error) {
      if (!isCurrent(id, requestVersion)) return;
      if (error instanceof ApiError && error.status === 401) {
        void options.onUnauthorized();
        return;
      }
      showError("Не удалось изменить доступ. Попробуйте ещё раз.");
    } finally {
      pending = false;
      select.disabled = false;
    }
  };

  const copyLink = async (): Promise<void> => {
    const id = openedNoteId;
    if (!options.isActive() || !dialog.open || !id || options.getNoteId() !== id) return;

    const requestVersion = version;
    const isCurrent = () =>
      options.isActive() && dialog.open && version === requestVersion && options.getNoteId() === id;

    showError("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(link.href);
      if (isCurrent()) options.showToast("Ссылка скопирована");
    } catch {
      if (isCurrent()) {
        showError(
          "Не удалось скопировать. Используйте пункт «Копировать адрес ссылки» в меню ссылки."
        );
      }
    }
  };

  const invite = async (): Promise<void> => {
    if (pending || !options.canManage()) return;

    const id = openedNoteId;
    if (!options.isActive() || !id || options.getNoteId() !== id) return;

    const login = input.value.trim();
    if (!login) {
      showError("Введите логин пользователя");
      input.focus();
      return;
    }

    const role = roleSelect.value;

    if (role !== "viewer" && role !== "editor") {
      showError("Выберите право доступа");
      return;
    }

    const requestVersion = version;
    const isCurrent = () =>
      options.isActive() && dialog.open && version === requestVersion && options.getNoteId() === id;

    pending = true;
    input.readOnly = true;
    roleSelect.disabled = true;
    submit.disabled = true;
    submit.textContent = "Отправляем…";
    showError("");

    try {
      await api.addCollaborator(id, login, role);
      if (!isCurrent()) return;

      input.value = "";
      void loadMembers(id);
      options.showToast(
        role === "viewer"
          ? "Доступ на просмотр предоставлен"
          : "Доступ на редактирование предоставлен"
      );
    } catch (error) {
      if (!isCurrent()) return;

      if (error instanceof ApiError && error.status === 401) {
        void options.onUnauthorized();
        return;
      }

      showError(error instanceof ApiError ? error.message : "Не удалось связаться с сервером");
    } finally {
      pending = false;
      input.readOnly = false;
      roleSelect.disabled = false;
      submit.disabled = false;
      submit.textContent = "Отправить";
    }
  };

  options.page.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (target.closest("[data-collaboration-close]")) {
        close();
        return;
      }

      if (target.closest("[data-collaboration-members-retry]") && openedNoteId) {
        void loadMembers(openedNoteId);
        return;
      }

      if (target.closest("[data-collaboration-copy]")) {
        void copyLink();
        return;
      }

      if (!target.closest("[data-collaboration-open]") || !options.canManage()) return;

      const id = options.getNoteId();
      if (!id || id === "new") {
        options.showToast("Сначала сохраните заметку");
        return;
      }

      if (dialog.open) return;

      version += 1;
      openedNoteId = id;
      form.reset();
      const url = new URL(`/notes/${encodeURIComponent(id)}`, window.location.origin);
      link.href = url.href;
      link.textContent = url.href;
      link.dataset.tooltip = url.href;
      showError("");
      members.replaceChildren();
      dialog.showModal();
      input.focus();
      void loadMembers(id);
    },
    { signal: events.signal }
  );

  members.addEventListener(
    "change",
    (event) => {
      if (event.target instanceof HTMLSelectElement) void changeAccess(event.target);
    },
    { signal: events.signal }
  );

  form.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      void invite();
    },
    { signal: events.signal }
  );

  return {
    close,
    destroy(): void {
      events.abort();
      close();
    },
  };
}
