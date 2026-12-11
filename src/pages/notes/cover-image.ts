const MAX_FILE_SIZE = 5 * 1024 * 1024;
const COVER_WIDTH = 1500;
const COVER_HEIGHT = 300;

export interface CoverCrop {
  image: HTMLImageElement;
  zoom: number;
  x: number;
  y: number;
}

export async function loadCoverCrop(source: Blob | string): Promise<CoverCrop> {
  let url: string;
  if (typeof source === "string") {
    url = source;
  } else {
    if (source.size > MAX_FILE_SIZE) throw new Error("Файл обложки больше 5 МБ");
    const supported =
      (!(source instanceof File) && source.type === "image/svg+xml") ||
      (source.type
        ? ["image/jpeg", "image/png", "image/webp"].includes(source.type)
        : /\.(?:jpe?g|png|webp)$/i.test(source instanceof File ? source.name : ""));
    if (!supported) throw new Error("Выберите изображение JPEG, PNG или WebP");
    url = URL.createObjectURL(source);
  }

  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return { image, zoom: 1, x: 0.5, y: 0.5 };
  } catch {
    throw new Error("Не удалось открыть изображение");
  } finally {
    if (typeof source !== "string") URL.revokeObjectURL(url);
  }
}

function scaledImage(crop: CoverCrop, canvas: HTMLCanvasElement) {
  const { naturalWidth, naturalHeight } = crop.image;
  const scale = Math.max(canvas.width / naturalWidth, canvas.height / naturalHeight) * crop.zoom;
  return { width: naturalWidth * scale, height: naturalHeight * scale };
}

export function drawCoverCrop(canvas: HTMLCanvasElement, crop: CoverCrop): void {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Не удалось подготовить обложку");
  const { width, height } = scaledImage(crop, canvas);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(
    crop.image,
    -(width - canvas.width) * crop.x,
    -(height - canvas.height) * crop.y,
    width,
    height
  );
}

export function moveCoverCrop(
  canvas: HTMLCanvasElement,
  crop: CoverCrop,
  deltaX: number,
  deltaY: number
): void {
  const { width, height } = scaledImage(crop, canvas);
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;

  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const spareX = width - canvas.width;
  const spareY = height - canvas.height;
  if (spareX > 0) crop.x = clamp(crop.x - (deltaX * canvas.width) / bounds.width / spareX);
  if (spareY > 0) crop.y = clamp(crop.y - (deltaY * canvas.height) / bounds.height / spareY);
  drawCoverCrop(canvas, crop);
}

export async function encodeCoverCrop(crop: CoverCrop, square = false): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = square ? COVER_HEIGHT : COVER_WIDTH;
  canvas.height = COVER_HEIGHT;
  drawCoverCrop(canvas, crop);

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/webp", 0.9);
  });
  if (!blob) throw new Error("Не удалось сохранить кадрированное изображение");
  if (blob.size > MAX_FILE_SIZE) throw new Error("Готовая обложка больше 5 МБ");
  const extension = blob.type === "image/webp" ? "webp" : "png";
  return new File([blob], `cover.${extension}`, { type: blob.type });
}
