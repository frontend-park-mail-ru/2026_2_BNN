import { api, ApiError } from "@/api";
import { SHARE_PATH } from "@/utils/auth-return";

type Share = { expires_at: string; url?: string };
type Method = "GET" | "POST" | "DELETE";

/** Управляет публичной ссылкой в меню доступа к заметке. */
export function publicLink(
  panel: HTMLElement,
  signal: AbortSignal,
  reposition: () => void,
  toast: (text: string, error?: boolean) => void
) {
  const state = panel.querySelector<HTMLElement>("[data-link-state]")!;
  const info = panel.querySelector<HTMLElement>("[data-link-info]")!;
  const field = panel.querySelector<HTMLElement>("[data-link-field]")!;
  const input = panel.querySelector<HTMLInputElement>("[data-link-url]")!;
  const button = (key: string) =>
    panel.querySelector<HTMLButtonElement>('[data-public-action="' + key + '"]')!;
  const issued = new Map<string, Share>();
  let current = "",
    active: Share | null = null,
    busy = false;
  let pending: Method = "GET";
  let send: ((url: string) => void) | undefined;
  let revision = 0;
  // Если окно переоткрыли во время записи, сначала ждём её завершения.
  const writes = new Map<string, Promise<void>>();

  function reset() {
    revision++;
    pending = "GET";
    current = "";
    input.value = "";
    active = null;
    send = undefined;
    busy = false;
  }
  function show(message: string, ...actions: string[]) {
    field.hidden = !actions.includes("copy");
    info.textContent = message;
    for (const b of panel.querySelectorAll<HTMLButtonElement>("[data-public-action]"))
      b.hidden = !actions.includes(b.dataset.publicAction!);
    reposition();
  }
  function display() {
    state.textContent = active ? "Активна" : "Неактивна";
    state.classList.toggle("is-active", !!active);
    input.value = active?.url ?? "";
    button("issue").textContent = active
      ? "Перевыпустить"
      : send
        ? "Создать и отправить"
        : "Создать ссылку";
    if (!active)
      return show("Любой, у кого есть ссылка, сможет прочитать заметку без входа.", "issue");
    const expires = new Date(active.expires_at).toLocaleString("ru", {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const text = "Только просмотр · до " + expires;
    if (!active.url)
      return show(
        text + ". Для повторной отправки нужна новая ссылка. Старая перестанет работать.",
        "issue",
        "revoke"
      );
    show(text, "copy", "issue", "revoke");
  }
  async function request(method: Method) {
    if (busy || !current) return;
    const id = current,
      rev = revision;
    busy = true;
    state.textContent = "";
    state.classList.remove("is-active");
    show(
      method === "GET"
        ? "Проверяем ссылку…"
        : method === "DELETE"
          ? "Отключаем…"
          : "Создаём ссылку…"
    );
    try {
      if (method === "GET" && writes.has(id)) {
        await writes.get(id);
        if (rev !== revision || signal.aborted) return;
      }
      const data = await api.request<{ share: Share | null }>(
        "/api/notes/" + encodeURIComponent(id) + "/share-link",
        { method, signal, cache: "no-store" }
      );
      if (signal.aborted) return;
      const share = method === "DELETE" ? null : data?.share;
      if (share === undefined || (share && !Number.isFinite(Date.parse(share.expires_at))))
        throw Error();
      if (method === "POST") {
        if (!share?.url) throw Error();
        const url = new URL(share.url, location.origin);
        if (url.origin !== location.origin || !SHARE_PATH.test(url.pathname + url.hash))
          throw Error();
        issued.set(id, {
          expires_at: share.expires_at,
          url: location.origin + url.pathname + url.hash,
        });
      }
      if (rev !== revision) return;
      const saved = issued.get(id);
      if (!share || saved?.expires_at !== share.expires_at) issued.delete(id);
      active = share ? (issued.get(id) ?? { expires_at: share.expires_at }) : null;
      display();
      if (method === "DELETE") toast("Ссылка отключена");
      if (send && active?.url) {
        const deliver = send;
        send = undefined;
        deliver(active.url);
      }
    } catch (e) {
      if (signal.aborted || rev !== revision) return;
      issued.delete(id);
      send = undefined;
      const status = e instanceof ApiError ? e.status : 0;
      show(
        status === 429
          ? "Слишком много запросов. Попробуйте позже."
          : status === 403
            ? "Проверьте права владельца и сессию."
            : status === 401
              ? "Войдите в аккаунт заново."
              : "Не удалось получить ссылку. Проверьте её статус.",
        "retry"
      );
    } finally {
      if (rev === revision) busy = false;
    }
  }
  function change(method: Method) {
    const id = current;
    if (writes.has(id)) return;
    const job = request(method).finally(() => writes.delete(id));
    writes.set(id, job);
    return job;
  }
  function open(id: string, deliver?: (url: string) => void) {
    reset();
    current = id;
    send = deliver;
    void request("GET");
  }
  async function action(key: string) {
    if (busy || !current) return;
    if (key === "retry") return request("GET");
    if (key === "cancel") {
      pending = "GET";
      display();
      return;
    }
    if (key === "confirm" && pending !== "GET") return change(pending);
    if (active && Date.parse(active.expires_at) <= Date.now()) return request("GET");
    if (key === "copy" && active?.url) {
      try {
        await navigator.clipboard.writeText(active.url);
        toast("Ссылка скопирована");
      } catch {
        input.select();
        toast("Скопируйте выделенную ссылку вручную", true);
      }
    } else if (key === "issue" || key === "revoke") {
      if (!active && key === "issue") return change("POST");
      pending = key === "issue" ? "POST" : "DELETE";
      button("confirm").textContent =
        key === "issue" ? (send ? "Перевыпустить и отправить" : "Перевыпустить") : "Отключить";
      show(
        "Старая ссылка перестанет работать для всех. Уже сохранённые копии останутся в библиотеках.",
        "confirm",
        "cancel"
      );
    }
  }
  return { open, action, reset };
}
