import { authStore } from "@/flux/auth/auth-store";
import { themeAsset } from "@/components/theme/theme";
import { api, ApiError } from "@/api";
import { navigate, router } from "@/router";
import { ensureAuth, resetAuth } from "@/flux/auth/auth-actions";
import { loadNotes } from "@/flux/notes/note-actions";
import { rememberNotePath, SHARE_PATH } from "@/utils/auth-return";
import { isUuid } from "@/utils/uuid";
import { readPublic, renderShared } from "./content";

function message(status: number) {
  switch (status) {
    case 400:
      return "Проверьте адрес ссылки.";
    case 403:
      return "Проверьте права доступа и обновите страницу.";
    case 413:
      return "Размер заметки или файлов превышает лимит.";
    case 429:
      return "Слишком много запросов. Попробуйте позже.";
    default:
      return "Не удалось связаться с сервером. Проверьте подключение и повторите попытку.";
  }
}
export class SharePage {
  private controller?: AbortController;
  async render() {
    return Handlebars.templates["shared-note"]({});
  }
  destroy() {
    this.controller?.abort();
  }
  mount(root: ParentNode) {
    const controller = (this.controller = new AbortController());
    const { signal } = controller;
    const path = "/share" + location.hash;
    const token = location.hash.slice(1);
    const live = () => !signal.aborted && location.hash.slice(1) === token;
    const find = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
    const paper = find(".shared-paper"),
      state = find("[data-shared-state]"),
      article = find("article");
    const save = find<HTMLButtonElement>("[data-shared-save]");
    const status = find("[data-copy-status]");
    const guest = find("[data-shared-guest]"),
      user = find("[data-shared-user]");
    const retry = state.querySelector("button")!;
    retry.onclick = () => void router();
    window.addEventListener(
      "hashchange",
      () => {
        if (!live() && location.pathname === "/share") void router();
      },
      { signal }
    );
    rememberNotePath("");
    let view: AbortController | undefined;
    function error(code: number) {
      view?.abort();
      guest.hidden = user.hidden = true;
      paper.hidden = true;
      article.replaceChildren();
      state.hidden = false;
      state.querySelector("h1")!.textContent =
        code === 404 ? "Ссылка недоступна" : "Не удалось открыть заметку";
      state.querySelector("p")!.textContent =
        code === 404
          ? "Возможно, владелец отключил доступ или срок действия ссылки истёк. Попросите его прислать новую ссылку."
          : message(code);
      retry.hidden = code === 404;
    }
    if (!SHARE_PATH.test(path)) {
      error(404);
      return;
    }
    function login(destination = "/login") {
      rememberNotePath(path);
      void navigate(destination);
    }
    for (const a of guest.querySelectorAll("a"))
      a.onclick = (e) => {
        e.preventDefault();
        login(a.pathname);
      };
    let loading = false;
    signal.addEventListener("abort", () => view?.abort(), { once: true });
    async function load() {
      loading = true;
      view?.abort();
      view = new AbortController();
      article.replaceChildren();
      paper.hidden = true;
      state.hidden = false;
      try {
        const data = await (await readPublic(token, view.signal)).json();
        if (!live()) return;
        renderShared(article, data, token, view.signal);
        state.hidden = true;
        paper.hidden = false;
        const authenticated = await ensureAuth();
        if (!live()) return;
        if (authenticated) {
          const avatar = user.querySelector("img")!;
          const source = api.avatarUrl(authStore.getState().user?.avatar ?? null);
          avatar.src =
            source && new URL(source, location.origin).origin === location.origin
              ? source
              : themeAsset("avatar");
        }
        guest.hidden = authenticated;
        user.hidden = !authenticated;
      } catch (e) {
        if (live()) error(e instanceof ApiError ? e.status : 0);
      } finally {
        loading = false;
      }
    }
    save.onclick = async () => {
      if (save.disabled || loading) return;
      save.disabled = true;
      save.textContent = "Сохраняем…";
      status.hidden = true;
      let posted = false;
      try {
        await api.request("/api/auth/me", { cache: "no-store", signal });
        if (!live()) return;
        posted = true;
        const result = await api.request<{ note_id: string }>("/api/shared-note/copy", {
          method: "POST",
          headers: { Authorization: "Bearer " + token },
          cache: "no-store",
          signal,
          redirect: "error",
          referrerPolicy: "no-referrer",
        });
        if (!isUuid(result?.note_id)) throw Error();
        if (!live()) return;
        await loadNotes({ retry: true });
        if (live()) await navigate("/notes/" + result.note_id);
      } catch (e) {
        if (!live()) return;
        const code = e instanceof ApiError ? e.status : 0;
        if (code === 401) {
          resetAuth("unauthenticated");
          login();
          return;
        }
        if (posted && (code === 409 || code === 404)) {
          await load();
          status.textContent =
            code === 409
              ? "Заметка изменилась. Проверьте обновлённый текст и подтвердите сохранение ещё раз."
              : "Не удалось скопировать одно из вложений. Попробуйте позже.";
        } else if (posted && (!code || code >= 500)) {
          await loadNotes({ retry: true });
          status.textContent =
            "Не удалось подтвердить сохранение. Проверьте «Мои заметки» перед повтором, чтобы не создать дубликат.";
        } else status.textContent = message(code);
        status.hidden = false;
      } finally {
        save.disabled = false;
        save.textContent = "Сохранить в библиотеку";
      }
    };
    save.disabled = true;
    void load().finally(() => {
      save.disabled = false;
    });
  }
}
