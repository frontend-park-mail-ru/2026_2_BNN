import { renderInlineHtml } from "../notes/editor/text/inline-format";
import {
  NOTE_COVER_PRESETS,
  NOTE_ICON_PRESETS,
  APPEARANCE_COLORS,
} from "@/domain/notes/cover-presets";
import { isUuid } from "@/utils/uuid";
import { ApiError } from "@/api";

interface Block {
  type: string;
  text: string;
  checked: boolean;
  rows: string[][] | null;
  language: string | null;
  attachment_id: string | null;
}
interface SharedNote {
  title: string;
  icon: string;
  cover:
    { kind: "preset"; preset_id: string; color: string } | { kind: "image"; url: string } | null;
  note_icon:
    { kind: "preset"; id: string; background: string } | { kind: "image"; url: string } | null;
  blocks: Block[];
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function inline(el: HTMLElement, text: string) {
  try {
    el.innerHTML = renderInlineHtml(text);
  } catch {
    el.textContent = text;
  }
  return el;
}
/** Запрашивает публичную заметку или её вложение по токену ссылки. */
export async function readPublic(token: string, signal: AbortSignal, id?: string) {
  const response = await fetch(
    "/api/public/shared-note" + (id ? "/attachments/" + encodeURIComponent(id) : ""),
    {
      headers: { Authorization: "Bearer " + token },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal,
    }
  );
  if (!response.ok) throw new ApiError("Ошибка загрузки", response.status);
  return response;
}
function decorate(note: SharedNote, article: HTMLElement, signal: AbortSignal) {
  const cover = note.cover,
    icon = note.note_icon;
  const image = node("img");
  image.className = "shared-cover";
  image.alt = "";
  if (cover?.kind === "image" && /^\/headers\/[a-f0-9-]+\.(?:png|jpe?g|webp)$/i.test(cover.url))
    image.src = cover.url;
  if (cover?.kind === "preset") {
    const preset = NOTE_COVER_PRESETS.find((p) => p.id === cover.preset_id);
    if (preset) {
      image.src = preset.src;
      if (/^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(cover.color))
        void fetch(preset.src, { signal })
          .then(async (res) => {
            if (!res.ok) return;
            const svg = (await res.text()).replace("#73B0FF", cover.color.slice(0, 7));
            if (!signal.aborted) image.src = "data:image/svg+xml," + encodeURIComponent(svg);
          })
          .catch(() => undefined);
    }
  }
  if (image.src) {
    image.onerror = () => image.remove();
    article.append(image);
  }
  const badge = node("span");
  badge.className = "shared-icon";
  const img = node("img");
  img.alt = "";
  if (icon?.kind === "image" && /^\/note-icons\/[a-f0-9-]+\.(?:png|jpe?g|webp)$/i.test(icon.url))
    img.src = icon.url;
  if (icon?.kind === "preset") {
    const preset = NOTE_ICON_PRESETS.find((p) => p.id === icon.id);
    if (preset) {
      img.src = preset.src;
      img.className = "note-preset-icon";
      badge.dataset.tagColor =
        APPEARANCE_COLORS.find(
          (c) => c.id === icon.background || c.color === icon.background?.toUpperCase()
        )?.color ?? "";
    }
  }
  if (img.src) badge.append(img);
  else if (note.icon) badge.textContent = note.icon;
  if (badge.childNodes.length) article.append(badge);
}
const extensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["application/pdf", "pdf"],
]);

/** Отображает заметку и загружает до трёх изображений одновременно. Отмена освобождает их URL. */
export function renderShared(
  article: HTMLElement,
  note: SharedNote,
  token: string,
  signal: AbortSignal
) {
  if (!Array.isArray(note.blocks) || typeof note.title !== "string") throw Error();
  const urls = new Set<string>();
  const jobs: Array<() => Promise<void>> = [];
  let running = 0;
  function drain() {
    while (!signal.aborted && jobs.length && running < 3) {
      running++;
      void jobs.shift()!().finally(() => {
        running--;
        drain();
      });
    }
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        const target = entry.target as HTMLElement;
        jobs.push(() => loadFile(target, target.dataset.attachment!, "image"));
      }
      drain();
    },
    { rootMargin: "180px" }
  );
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      jobs.length = 0;
      urls.forEach((url) => URL.revokeObjectURL(url));
    },
    { once: true }
  );
  async function loadFile(target: HTMLElement, id: string, type: string) {
    target.textContent = "Загрузка…";
    try {
      const blob = await (await readPublic(token, signal, id)).blob();
      if (signal.aborted) return;
      const ext = extensions.get(blob.type);
      if (!ext || blob.size > 10 * 1024 * 1024 || (type === "image" && ext === "pdf"))
        throw Error();
      const src = URL.createObjectURL(blob);
      if (type === "image") {
        urls.add(src);
        const image = node("img");
        image.src = src;
        image.alt = "Изображение заметки";
        image.onerror = () => {
          target.textContent = "Изображение недоступно";
        };
        target.replaceChildren(image);
      } else {
        const a = node("a");
        a.href = src;
        a.download = "attachment." + ext;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(src), 30000);
        target.textContent = "Скачать файл";
      }
    } catch {
      target.textContent =
        type === "image" ? "Изображение недоступно" : "Не удалось скачать · Повторить";
    }
  }
  decorate(note, article, signal);
  article.append(node("h1", note.title || "Без названия"));
  let list: HTMLUListElement | HTMLOListElement | undefined;
  for (const block of note.blocks) {
    const text = typeof block.text === "string" ? block.text : "";
    if (block.type === "bulleted" || block.type === "numbered") {
      const tag = block.type === "bulleted" ? "ul" : "ol";
      if (list?.localName !== tag) {
        list = node(tag);
        article.append(list);
      }
      list.append(inline(node("li"), text));
      continue;
    }
    list = undefined;
    switch (block.type) {
      case "subnote":
        article.append(node("small", "Дочерняя заметка"));
        break;
      case "checklist": {
        const row = node("div");
        row.className = "shared-check";
        const check = node("input");
        check.type = "checkbox";
        check.checked = block.checked;
        check.disabled = true;
        row.append(check, inline(node("span"), text));
        article.append(row);
        break;
      }
      case "table": {
        const rows = block.rows;
        if (
          !Array.isArray(rows) ||
          !rows[0]?.length ||
          !rows.every(
            (r) =>
              Array.isArray(r) &&
              r.length === rows[0].length &&
              r.every((v) => typeof v === "string")
          )
        ) {
          article.append(inline(node("p"), text));
          break;
        }
        const wrap = node("div");
        wrap.className = "shared-table";
        const table = node("table");
        for (const row of rows) {
          const tr = table.insertRow();
          for (const cell of row) inline(tr.insertCell(), cell);
        }
        wrap.append(table);
        article.append(wrap);
        break;
      }
      case "code": {
        const box = node("section");
        box.className = "shared-code";
        box.append(node("small", block.language || "Код"), node("pre", text));
        article.append(box);
        break;
      }
      case "image":
      case "file": {
        const id = block.attachment_id;
        const figure = node("figure");
        if (!isUuid(id)) figure.append(node("small", "Вложение недоступно"));
        else if (block.type === "image") {
          const holder = node("div", "Загрузка изображения…");
          holder.dataset.attachment = id;
          figure.append(holder);
          observer.observe(holder);
        } else {
          const download = node("button", "Скачать файл");
          download.onclick = async () => {
            download.disabled = true;
            try {
              await loadFile(download, id, "file");
            } finally {
              download.disabled = false;
            }
          };
          figure.append(download);
        }
        if (text) figure.append(inline(node("figcaption"), text));
        article.append(figure);
        break;
      }
      default: {
        const tag =
          block.type === "heading"
            ? "h2"
            : block.type === "subtitle"
              ? "h3"
              : block.type === "quote"
                ? "blockquote"
                : "p";
        article.append(inline(node(tag), text));
      }
    }
  }
}
