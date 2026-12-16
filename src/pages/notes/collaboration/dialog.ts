import { inviteUrl } from "@/utils/note-invite";
import { api, ApiError, type NoteCollaborator } from "@/api";
import { mountRolePicker } from "@/pages/notes/collaboration/role-picker";

/**
 * Диалог участников: список, приглашение по логину и смена роли.
 * Открыть его может только владелец.
 *
 * @param options Страница, id заметки и колбэки доступа.
 * @returns Команды диалога или `null`, если в разметке нет нужных узлов.
 */
export function mountCollaborationDialog(options: {
  page: HTMLElement;
  canManage: (id: string) => boolean;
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
  const roles = mountRolePicker(dialog, events.signal);
  roles.decorate(roleSelect);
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
    roles.close();
    dialog.close();
  };

  const isCurrent = (id: string, requestVersion: number): boolean =>
    options.isActive() &&
    options.canManage(id) &&
    dialog.open &&
    version === requestVersion &&
    openedNoteId === id;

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
      roles.decorate(select);
      content.append(fragment);
    }
    roles.close();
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
    roles.sync(select);
    showError("");
    try {
      if (action === "remove") await api.removeCollaborator(id, userId);
      else await api.addCollaborator(id, login, action);

      if (!isCurrent(id, requestVersion)) return;
      if (action === "remove") select.closest("li")?.remove();
      else {
        select.dataset.role = action;
        select.value = action;
        roles.sync(select);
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
      roles.sync(select);
    }
  };

  const copyLink = async (): Promise<void> => {
    const id = openedNoteId;
    if (!options.isActive() || !dialog.open || !id || !options.canManage(id)) return;

    const requestVersion = version;
    const isCurrent = () =>
      options.isActive() && dialog.open && version === requestVersion && openedNoteId === id;

    showError("");
    const button = dialog.querySelector<HTMLButtonElement>("[data-collaboration-copy]")!;
    button.disabled = true;
    button.textContent = "Готовим…";
    const ready = inviteUrl(id).then((url) => {
      if (!isCurrent()) throw new Error("Dialog closed");
      link.href = url;
      link.textContent = url;
      return url;
    });
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": ready.then((url) => new Blob([url], { type: "text/plain" })),
          }),
        ]);
      } else {
        const url = await ready;
        await navigator.clipboard.writeText(url);
      }
      if (isCurrent()) {
        button.textContent = "Скопировано";
        options.showToast("Ссылка скопирована");
      }
    } catch {
      const url = await ready.catch(() => null);
      if (isCurrent()) {
        button.textContent = "Скопировать";
        showError(
          url
            ? "Скопируйте адрес ссылки вручную через меню ссылки."
            : "Не удалось получить приглашение. Попробуйте ещё раз."
        );
      }
    } finally {
      if (isCurrent()) button.disabled = false;
    }
  };

  const invite = async (): Promise<void> => {
    if (pending) return;

    const id = openedNoteId;
    if (!options.isActive() || !id || !options.canManage(id)) return;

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
      options.isActive() && dialog.open && version === requestVersion && openedNoteId === id;

    pending = true;
    input.readOnly = true;
    roleSelect.disabled = true;
    roles.sync(roleSelect);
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
      roles.sync(roleSelect);
      submit.disabled = false;
      submit.textContent = "Отправить";
    }
  };

  const open = (id: string): void => {
    if (dialog.open || !options.canManage(id)) return;
    version += 1;
    openedNoteId = id;
    form.reset();
    roles.sync(roleSelect);
    const copy = dialog.querySelector<HTMLButtonElement>("[data-collaboration-copy]")!;
    copy.disabled = false;
    copy.textContent = "Скопировать";
    link.removeAttribute("href");
    link.textContent = "Приглашение на просмотр";
    showError("");
    members.replaceChildren();
    dialog.showModal();
    input.focus();
    void loadMembers(id);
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
    open,
    close,
    destroy(): void {
      events.abort();
      close();
    },
  };
}
