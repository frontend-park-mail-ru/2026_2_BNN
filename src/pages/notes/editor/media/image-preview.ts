import type { BlockContent } from "@/types/note";

/** Резервирует место с пропорциями исходного изображения на время скачивания. */
export async function readImageSize(file: File): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  } catch {
    return null;
  }
}

/** Подключает предпросмотр изображений в редакторе. */
export function mountImagePreviews(
  region: HTMLElement,
  signal: AbortSignal,
  canEdit: () => boolean,
  readBlock: (block: HTMLElement) => BlockContent | null,
  scheduleSave: () => void
): void {
  function mountResize(frame: HTMLElement) {
    const block = frame.closest<HTMLElement>("[data-block]");
    if (!block) return;
    const canvas = frame.querySelector<HTMLElement>(".image-canvas")!;
    const grip = canvas.querySelector<HTMLElement>(".image-grip")!;
    if (grip.onpointerdown) return;
    const clamp = (value: number) => Math.min(100, Math.max(10, Math.round(value)));
    let saved = 0;

    function select(width: number) {
      canvas.classList.toggle("has-width", width > 0);
      canvas.style.width = width ? width + "%" : "";
      const percent = width || clamp((100 * canvas.offsetWidth) / (frame.clientWidth || 1));
      grip.ariaValueNow = String(percent);
      grip.ariaValueText = width ? percent + "%" : "Авто";
    }

    function minimumPercent(): number {
      const min = parseFloat(getComputedStyle(canvas).getPropertyValue("--preview-min-width")) || 0;
      return clamp((100 * min) / (frame.clientWidth || 1));
    }

    function commit(size: number) {
      // Если ограничение ширины не дало уменьшить картинку, сохраняем исходный процент.
      if (saved && Math.max(saved, size) <= minimumPercent()) {
        select(saved);
        return;
      }
      const content = readBlock(block!);
      if (!canEdit() || content?.type !== "image" || saved === size) {
        select(saved);
        return;
      }
      content.widthPercent = size;
      block!.dataset.content = JSON.stringify(content);
      saved = size;
      select(size);
      scheduleSave();
    }

    const initial = readBlock(block)?.widthPercent;
    saved =
      typeof initial === "number" && Number.isFinite(initial) && initial > 0 ? clamp(initial) : 0;
    select(saved);
    let drag: {
      id: number;
      x: number;
      y: number;
      width: number;
      ratio: number;
      size: number;
    } | null = null;
    grip.onpointerdown = (event) => {
      if (!canEdit() || drag || event.button !== 0 || !frame.clientWidth) return;
      event.preventDefault();
      const { width, height } = canvas.getBoundingClientRect();
      if (!width) return;
      grip.setPointerCapture(event.pointerId);
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        width,
        ratio: height / width,
        size: saved,
      };
      canvas.classList.add("is-resizing");
    };
    grip.onpointermove = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) < 3) return;
      // Проецируем движение угла на диагональ, сохраняя пропорции снимка.
      const delta = (dx + dy * drag.ratio) / (1 + drag.ratio ** 2);
      drag.size = clamp((100 * (drag.width + delta)) / frame.clientWidth);
      select(drag.size);
    };
    function finish(event: PointerEvent) {
      if (!drag || drag.id !== event.pointerId) return;
      const size = drag.size;
      drag = null;
      canvas.classList.remove("is-resizing");
      if (event.type === "pointerup" && region.contains(frame) && !signal.aborted) commit(size);
      else select(saved);
    }
    grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = finish;
    grip.onkeydown = (event) => {
      if (!frame.clientWidth) return;
      // На телефоне предпросмотр может быть шире сохранённого процента.
      const value = (100 * canvas.getBoundingClientRect().width) / frame.clientWidth;
      const step = event.shiftKey ? 10 : 1;
      const keys: Record<string, number> = {
        ArrowLeft: value - step,
        ArrowDown: value - step,
        ArrowRight: value + step,
        ArrowUp: value + step,
        Home: 10,
        End: 100,
      };
      if (!Object.hasOwn(keys, event.key) || drag) return;
      event.preventDefault();
      event.stopPropagation();
      commit(clamp(keys[event.key]));
    };
  }

  async function reveal(image: HTMLImageElement, frame: HTMLElement): Promise<void> {
    try {
      await image.decode();
      frame.dataset.imageState = "ready";
      mountResize(frame);
    } catch {
      frame.dataset.imageState = "error";
    }
  }

  region.addEventListener(
    "load",
    ({ target }) => {
      if (!(target instanceof HTMLImageElement)) return;
      const frame = target.closest<HTMLElement>("[data-image-state]");
      if (frame) void reveal(target, frame);
    },
    { capture: true, signal }
  );
  region.addEventListener(
    "error",
    ({ target }) => {
      if (!(target instanceof HTMLImageElement)) return;
      const frame = target.closest<HTMLElement>("[data-image-state]");
      if (frame) frame.dataset.imageState = "error";
    },
    { capture: true, signal }
  );
  region.addEventListener(
    "click",
    ({ target }) => {
      if (!(target instanceof Element)) return;
      const frame = target
        .closest("[data-image-retry]")
        ?.closest<HTMLElement>("[data-image-state]");
      const image = frame?.querySelector("img");
      const source = image?.getAttribute("src");
      if (!frame || !image || !source) return;
      frame.dataset.imageState = "loading";
      image.loading = "eager";
      image.src = source;
    },
    { signal }
  );

  for (const frame of region.querySelectorAll<HTMLElement>("[data-image-state]")) {
    const image = frame.querySelector("img");
    if (!image?.complete) continue;
    if (image.naturalWidth) void reveal(image, frame);
    else frame.dataset.imageState = "error";
  }
}
