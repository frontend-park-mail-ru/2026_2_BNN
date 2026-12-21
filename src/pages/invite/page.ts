import { ApiError } from "@/api";
import { resetAuth } from "@/flux/auth/auth-actions";
import { loadNote, loadNotes, applyNoteRole } from "@/flux/notes/note-actions";
import { router } from "@/router";
import { rememberNotePath } from "@/utils/auth-return";
import { acceptInvite, invitePath } from "@/utils/note-invite";

export class InvitePage {
  private generation = 0;

  async render(): Promise<string> {
    return Handlebars.templates.invite({});
  }

  async mount(root: ParentNode): Promise<void> {
    const generation = ++this.generation;
    const route = invitePath(new URL(location.href));
    const status = root.querySelector<HTMLElement>("[data-invite-status]")!;
    const retry = root.querySelector<HTMLButtonElement>("[data-invite-retry]")!;
    if (!route) {
      status.textContent = "Ссылка неполная. Попросите владельца прислать её ещё раз.";
      return;
    }
    const current = () =>
      generation === this.generation && route === invitePath(new URL(location.href));
    try {
      const { note_id: id, role } = await acceptInvite(route.slice("/invite#".length));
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
      status.textContent = inviteErrorMessage(code);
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

function inviteErrorMessage(code: number): string {
  switch (code) {
    case 410:
      return "Срок приглашения истёк или владелец отозвал ссылку. Попросите новую.";
    case 404:
      return "Ссылка недействительна или заметка удалена.";
    case 403:
      return "Доступ ограничен. Проверьте аккаунт или обратитесь к владельцу заметки.";
    default:
      return "Не удалось принять приглашение. Проверьте подключение и повторите попытку.";
  }
}
