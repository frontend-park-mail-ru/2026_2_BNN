import { ApiError } from "@/api";
import { resetAuth } from "@/flux/auth/auth-actions";
import { loadNote, loadNotes, applyNoteRole } from "@/flux/notes/note-actions";
import { router } from "@/router";
import { rememberNotePath } from "@/utils/auth-return";
import { acceptInvite, invitePath } from "@/utils/note-invite";

export class InvitePage {
  private generation = 0;

  async render(): Promise<string> {
    return `<main class="not-found"><section class="invite-card">
      <h1>Приглашение в заметку</h1>
      <p role="status">Проверяем доступ…</p>
      <button class="modal__button" type="button" hidden>Повторить</button>
      <a class="not-found__link" href="/notes/all" data-link>Все заметки</a>
    </section></main>`;
  }

  async mount(root: ParentNode): Promise<void> {
    const generation = ++this.generation;
    const route = invitePath(new URL(location.href));
    const status = root.querySelector<HTMLElement>(".invite-card p")!;
    const retry = root.querySelector<HTMLButtonElement>(".invite-card button")!;
    if (!route) {
      status.textContent = "Ссылка неполная. Попросите владельца прислать её ещё раз.";
      return;
    }
    const current = () =>
      generation === this.generation && route === invitePath(new URL(location.href));
    try {
      const { note_id: id, role } = await acceptInvite(route.slice(8));
      if (!current()) return;
      await loadNotes({ retry: true });
      if (!current()) return;
      await loadNote(id, { retry: true });
      if (!current()) return;
      applyNoteRole(id, role);
      history.replaceState(null, "", "/notes/" + id);
      await router();
    } catch (error) {
      if (!current()) return;
      const code = error instanceof ApiError ? error.status : 0;
      if (code === 401) {
        rememberNotePath(route);
        resetAuth("unauthenticated");
        history.replaceState(null, "", "/login");
        await router();
        return;
      }
      status.textContent =
        code === 410
          ? "Срок приглашения истёк или владелец отозвал ссылку. Попросите новую."
          : code === 404
            ? "Ссылка недействительна или заметка удалена."
            : code === 403
              ? "Доступ ограничен. Проверьте аккаунт или обратитесь к владельцу заметки."
              : "Не удалось принять приглашение. Проверьте подключение и повторите попытку.";
      retry.hidden = code === 404 || code === 410;
      retry.onclick = () => {
        retry.disabled = true;
        void router();
      };
    }
  }

  destroy(): void {
    this.generation++;
  }
}
