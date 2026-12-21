import { api, ApiError } from "@/api";

export const runnable = ["python", "javascript", "go", "cpp"];
const aliases = new Set([
  ...runnable,
  "python3",
  "py",
  "js",
  "node",
  "nodejs",
  "node.js",
  "golang",
  "c++",
  "cxx",
]);
export const supported = (language: string) => aliases.has(language.trim().toLowerCase());

export const states = {
  queued: "В очереди",
  running: "Выполняется…",
  succeeded: "Выполнено",
  compile_error: "Ошибка компиляции",
  runtime_error: "Ошибка выполнения",
  timed_out: "Превышен лимит выполнения — 5 секунд",
  failed: "Не удалось выполнить программу",
};
export type Result = {
  state: keyof typeof states;
  block_version: number;
  stdout?: string;
  stderr?: string;
  compile_output?: string;
  time_seconds?: string;
};
export type Job = { path: string; version: number; expires: number };

const bytes = (s: string) => new TextEncoder().encode(s).byteLength;
/** Проверяет язык, код и стандартный ввод перед запуском. */
export function validate(text: string, language: string, stdin: string) {
  if (!supported(language)) return "Выберите Python, JavaScript, Go или C++.";
  if (!text.trim()) return "Введите код для запуска.";
  if (text.includes("\0") || stdin.includes("\0"))
    return "Удалите нулевые символы из кода и входных данных.";
  if (bytes(text) > 100000) return "Код превышает 100 000 байт. Сократите программу.";
  if (bytes(stdin) > 65536) return "Входные данные превышают 65 536 байт.";
  return "";
}

/** Запускает выполнение кода для указанной версии блока. */
export async function start(
  note: string,
  block: string,
  version: number,
  stdin: string,
  signal: AbortSignal
): Promise<Job> {
  const path = `/api/notes/${encodeURIComponent(note)}/blocks/${encodeURIComponent(block)}/runs`;
  const body = JSON.stringify({ expected_block_version: version, stdin });
  if (bytes(body) > 400 * 1024) throw new ApiError("", 413);
  const data = await api.request<{ run_id: string; block_version: number }>(path, {
    method: "POST",
    body,
    cache: "no-store",
    signal,
  });
  if (!data?.run_id || data.block_version !== version) throw new Error("Invalid run");
  return {
    path: path + "/" + encodeURIComponent(data.run_id),
    version,
    expires: Date.now() + 900000,
  };
}

function wait(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

/** Опрашивает статус задания до завершения, отмены или исчерпания попыток. */
export async function poll(job: Job, signal: AbortSignal, update: (value: Result) => void) {
  let delay = 2000;
  for (let i = 0; i < 30; i++) {
    await wait(delay, signal);
    signal.throwIfAborted();
    if (Date.now() >= job.expires) throw new ApiError("", 404);
    try {
      const data = await api.request<Result>(job.path, { cache: "no-store", signal });
      signal.throwIfAborted();
      if (!data || !Object.hasOwn(states, data.state) || data.block_version !== job.version)
        throw new Error("Invalid result");
      update(data);
      if (data.state !== "queued" && data.state !== "running") return true;
      delay = 2000;
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status !== 429 && error.code !== "provider_busy"))
        throw error;
      delay = (error.retryAfter ?? 5) * 1000;
    }
  }
  return false;
}

/** Преобразует ошибку запуска кода в сообщение для пользователя. */
export function message(error: unknown) {
  if (!(error instanceof ApiError)) return "Не удалось получить ответ. Проверьте соединение.";
  if (error.code === "execution_disabled") return "Запуск программ временно отключён.";
  if (error.code === "provider_busy") return "Сервис занят. Повторите попытку позже.";
  if (error.code === "unsupported_language") return "Этот язык пока не поддерживается.";
  const errors: Record<number, string> = {
    400: "Проверьте версию блока и входные данные.",
    401: "Сессия истекла. Войдите снова.",
    403: "Запуск недоступен. Проверьте права или обновите страницу.",
    404: "Блок или результат недоступен. Обновите заметку.",
    409: "Код изменился. Сверьте правки с актуальной версией и запустите вручную.",
    413: "Сократите входные данные.",
    422: "Проверьте код, его размер и язык.",
    429: "Слишком много запросов. Дождитесь окончания паузы.",
    504: "Сервис не успел ответить.",
  };
  return errors[error.status] ?? "Сервис выполнения временно недоступен.";
}
