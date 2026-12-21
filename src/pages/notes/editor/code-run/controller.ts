import { api, ApiError } from "@/api";
import { authStore } from "@/flux/auth/auth-store";
import { applyNoteRole } from "@/flux/notes/note-actions";
import { getNote } from "@/pages/notes/selectors";
import { message, poll, start, supported, validate, type Job } from "./service";
import { terminal } from "./terminal";

type Session = {
  controller: AbortController;
  busy: boolean;
  job?: Job;
  text: string;
  language: string;
  version?: number;
};
const language = (p: HTMLElement) =>
  p.querySelector<HTMLInputElement>("[data-language]")!.value.trim();
const source = (p: HTMLElement) => p.querySelector<HTMLTextAreaElement>(".structured__code")!.value;
const blockId = (p: HTMLElement) => p.closest<HTMLElement>("[data-block]")?.dataset.blockId;

/** Подключает запуск кода и отслеживает состояние заданий в редакторе. */
export function mountRuns(
  page: HTMLElement,
  main: HTMLElement,
  signal: AbortSignal,
  noteId: () => string | undefined,
  save: () => Promise<boolean>
) {
  const sessions = new Map<HTMLElement, Session>();
  const dialog = page.querySelector<HTMLDialogElement>("[data-run-consent]")!;
  let confirmed = false;
  let blockedUntil = 0;
  let disabled = false;
  let timer: number | undefined;
  function allowed() {
    const role = getNote(noteId())?.role;
    return role === "owner" || role === "editor";
  }
  function clear(panel: HTMLElement) {
    sessions.get(panel)?.controller.abort();
    sessions.delete(panel);
    panel.querySelector<HTMLElement>("[data-terminal]")!.hidden = true;
    panel.querySelector<HTMLElement>("[data-stale]")!.hidden = true;
  }
  function syncPanel(panel: HTMLElement) {
    const button = panel.querySelector<HTMLButtonElement>("[data-run]")!;
    const input = panel.querySelector<HTMLElement>("[data-input-panel]")!;
    const enable = allowed();
    button.hidden = input.hidden = !enable;
    if (!enable) {
      clear(panel);
      panel.querySelector<HTMLTextAreaElement>("[data-stdin]")!.value = "";
      return;
    }
    const session = sessions.get(panel);
    const seconds = Math.max(0, Math.ceil((blockedUntil - Date.now()) / 1000));
    const valid = supported(language(panel));
    button.disabled = !!session?.busy || !valid || seconds > 0 || disabled;
    button.setAttribute("aria-busy", String(!!session?.busy));
    const label = session?.busy ? "Запуск…" : seconds ? "Через " + seconds + " с" : "Запустить";
    if (button.textContent !== label) button.textContent = label;
    if (!valid) button.dataset.tooltip = "Запуск доступен для Python, JavaScript, Go и C++";
    else delete button.dataset.tooltip;
    if (session?.version) {
      const saved = getNote(noteId())?.blocks.find((b) => b.id === blockId(panel));
      panel.querySelector<HTMLElement>("[data-stale]")!.hidden =
        source(panel) === session.text &&
        language(panel) === session.language &&
        (!saved?.version || saved.version <= session.version);
    }
  }
  function sync() {
    for (const panel of sessions.keys()) if (!main.contains(panel)) clear(panel);
    main
      .querySelectorAll<HTMLElement>("[data-run]")
      .forEach((b) => syncPanel(b.closest<HTMLElement>("[data-structured]")!));
  }
  function consent() {
    const id = authStore.getState().user?.id;
    const key = "bnn:compiler-consent:v1:" + id;
    try {
      if (id && localStorage.getItem(key) === "yes") confirmed = true;
    } catch {
      /* Приватный режим */
    }
    if (confirmed) return Promise.resolve(true);
    dialog.returnValue = "";
    return new Promise<boolean>((resolve) => {
      dialog.onclose = () => {
        dialog.onclose = null;
        confirmed = dialog.returnValue === "confirm";
        if (confirmed && id) {
          try {
            localStorage.setItem(key, "yes");
          } catch {
            /* Только на текущей странице */
          }
        }
        resolve(confirmed);
      };
      dialog.showModal();
    });
  }
  async function run(panel: HTMLElement, resume: boolean) {
    const old = sessions.get(panel);
    if (!allowed() || old?.busy || dialog.open || disabled || Date.now() < blockedUntil) return;
    if (resume && !old?.job) return;
    const ui = terminal(panel);
    const text = source(panel),
      lang = language(panel);
    const stdin = panel.querySelector<HTMLTextAreaElement>("[data-stdin]")!.value;
    if (!resume) {
      const problem = validate(text, lang, stdin);
      if (problem) {
        clear(panel);
        ui.fold(false);
        ui.show("Проверьте данные", "error", problem);
        return;
      }
      if (
        !(await consent()) ||
        !main.contains(panel) ||
        signal.aborted ||
        !allowed() ||
        sessions.get(panel) !== old
      )
        return;
    }
    old?.controller.abort();
    const s: Session = { controller: new AbortController(), busy: true, text, language: lang };
    if (resume && old?.job)
      Object.assign(s, {
        job: old.job,
        text: old.text,
        language: old.language,
        version: old.version,
      });
    sessions.set(panel, s);
    const abort = s.controller.signal;
    const current = () =>
      !abort.aborted && sessions.get(panel) === s && main.contains(panel) && allowed();
    ui.fold(false);
    panel.querySelector<HTMLElement>("[data-stale]")!.hidden = true;
    ui.show(resume ? "Проверяем результат…" : "Сохраняем код…");
    syncPanel(panel);
    try {
      if (!s.job) {
        if (!(await save())) {
          if (current())
            ui.show(
              "Запуск остановлен",
              "error",
              "Не удалось сохранить заметку. Проверьте соединение и конфликты правок."
            );
          return;
        }
        if (!current()) return;
        const id = noteId(),
          bid = blockId(panel);
        if (!id || !bid) throw new ApiError("", 404);
        const fresh = await api.getFreshNote(id, abort);
        if (!current()) return;
        if (fresh.role !== "owner" && fresh.role !== "editor") throw new ApiError("", 403);
        const block = fresh.blocks?.find((b) => b.id === bid);
        if (
          !block?.version ||
          block.content.type !== "code" ||
          block.content.text !== text ||
          (block.content.language ?? "") !== lang ||
          source(panel) !== text ||
          language(panel) !== lang ||
          blockId(panel) !== bid ||
          noteId() !== id
        )
          throw new ApiError("", 409);
        s.version = block.version;
        ui.show("Отправляем…");
        s.job = await start(id, bid, block.version, stdin, abort);
        if (!current()) return;
        ui.show("В очереди");
      }
      const done = await poll(s.job, abort, (result) => {
        if (current()) ui.result(result);
      });
      if (!done && current()) {
        ui.show("Опрос приостановлен", "error");
        ui.retry.hidden = false;
      }
    } catch (error) {
      if (!current()) return;
      ui.fold(false);
      ui.show(s.job ? "Ошибка получения результата" : "Ошибка запуска", "error", message(error));
      const status = error instanceof ApiError ? error.status : 0;
      if (status === 429 && error instanceof ApiError) {
        blockedUntil = Date.now() + (error.retryAfter ?? 6) * 1000;
        clearInterval(timer);
        timer = window.setInterval(() => {
          sync();
          if (Date.now() >= blockedUntil) clearInterval(timer);
        }, 1000);
      }
      if (error instanceof ApiError && error.code === "execution_disabled") disabled = true;
      if (status === 403) {
        const id = noteId();
        if (id)
          void api
            .getFreshNote(id, abort)
            .then((note) => {
              if (current() && note.role) applyNoteRole(id, note.role);
            })
            .catch(() => {});
      }
      ui.retry.hidden = !s.job || disabled || [401, 403, 404, 409].includes(status);
    } finally {
      s.busy = false;
      if (current()) sync();
    }
  }
  function click(target: Element) {
    const panel = target.closest<HTMLElement>("[data-structured]");
    if (!panel || !panel.querySelector("[data-run]")) return false;
    if (target.closest("[data-run], [data-recheck]")) {
      void run(panel, !!target.closest("[data-recheck]"));
      return true;
    }
    if (!target.closest("[data-console]")) return false;
    const ui = terminal(panel);
    if (target.closest("[data-fold]")) ui.fold(!ui.output.hidden);
    if (target.closest("[data-copy-result]")) void ui.copyOutput();
    if (target.closest("[data-close-result]")) {
      clear(panel);
      syncPanel(panel);
    }
    return true;
  }
  function reset() {
    dialog.close();
    for (const panel of sessions.keys()) clear(panel);
  }
  const observer = new MutationObserver((records) => {
    if (
      records.some((r) =>
        [...r.addedNodes, ...r.removedNodes].some(
          (n) =>
            n instanceof Element && (n.matches("[data-block]") || n.querySelector("[data-block]"))
        )
      )
    )
      sync();
  });
  observer.observe(main, { childList: true, subtree: true });
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      clearInterval(timer);
      reset();
    },
    { once: true }
  );
  sync();
  return { sync, syncPanel, click, reset };
}
