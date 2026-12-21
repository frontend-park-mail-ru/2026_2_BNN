import { states, type Result } from "./service";

/** Создаёт интерфейс консоли для блока кода. */
export function terminal(panel: HTMLElement) {
  const root = panel.querySelector<HTMLElement>("[data-terminal]")!;
  const status = root.querySelector<HTMLElement>("[data-state]")!;
  const output = root.querySelector<HTMLElement>("[data-output]")!;
  const copy = root.querySelector<HTMLButtonElement>("[data-copy-result]")!;
  const retry = root.querySelector<HTMLButtonElement>("[data-recheck]")!;
  const toggle = root.querySelector<HTMLButtonElement>("[data-fold]")!;
  function fold(hidden: boolean) {
    output.hidden = hidden;
    toggle.setAttribute("aria-expanded", String(!hidden));
    toggle.setAttribute("aria-label", hidden ? "Развернуть вывод" : "Свернуть вывод");
  }
  function show(label: string, tone = "busy", detail = "") {
    root.hidden = false;
    root.dataset.tone = tone;
    status.textContent = label;
    output.replaceChildren();
    retry.hidden = true;
    copy.hidden = true;
    copy.textContent = "Копировать";
    if (detail) append("", detail);
  }
  function append(name: string, value: string) {
    if (name) {
      const title = document.createElement("strong");
      title.textContent = name;
      output.append(title);
    }
    const pre = document.createElement("pre");
    pre.textContent = value;
    output.append(pre);
  }
  function result(data: Result) {
    const busy = data.state === "queued" || data.state === "running";
    const time = data.time_seconds ? " · " + data.time_seconds + " с" : "";
    show(states[data.state] + time, busy ? "busy" : data.state === "succeeded" ? "ok" : "error");
    if (data.stdout) append("Вывод", data.stdout);
    if (data.compile_output) append("Компилятор", data.compile_output);
    if (data.stderr) append("Ошибки", data.stderr);
    copy.hidden = !output.childElementCount;
    if (copy.hidden && data.state === "succeeded") append("", "Выполнено без вывода");
    if (!busy && data.state !== "succeeded") fold(false);
  }
  async function copyOutput() {
    try {
      await navigator.clipboard.writeText(
        Array.from(output.querySelectorAll("pre"), (pre) => pre.textContent).join("\n")
      );
      copy.textContent = "Скопировано";
    } catch {
      copy.textContent = "Скопируйте вручную";
    }
  }
  return { root, output, fold, show, result, retry, copyOutput };
}
