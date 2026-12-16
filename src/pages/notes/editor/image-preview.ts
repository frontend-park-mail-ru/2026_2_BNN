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

export function mountImagePreviews(region: HTMLElement, signal: AbortSignal): void {
  async function reveal(image: HTMLImageElement, frame: HTMLElement): Promise<void> {
    try {
      await image.decode();
      frame.dataset.imageState = "ready";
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
