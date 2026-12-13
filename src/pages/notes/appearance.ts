import type { ReadonlyState } from "@/flux/base-store";
import type { NoteStateItem } from "@/flux/notes/note-action-types";
import { APPEARANCE_COLORS } from "./cover-presets";
import { AvatarCrop } from "@/pages/profile/avatar-crop";
import { saveNoteCover, saveNoteIcon } from "@/flux/notes/note-actions";
import {
  drawCoverCrop,
  encodeCoverCrop,
  loadCoverCrop,
  moveCoverCrop,
  type CoverCrop,
} from "@/pages/notes/cover-image";

/** Управляет панелью оформления и обновляет её независимо от DOM редактора. */
export function mountNoteAppearance(region: HTMLElement, signal: AbortSignal) {
  let noteId: string | undefined;
  let panelVersion = 0;
  let busy = false;
  let crop: CoverCrop | null = null;
  let iconCrop: AvatarCrop | null = null;
  let mobileEntry = false;
  let drag: { pointerId: number; x: number; y: number } | null = null;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function reveal(element: HTMLElement, distance: number, duration: number): void {
    if (reducedMotion.matches) return;
    element.getAnimations().forEach((animation) => animation.cancel());
    element.animate(
      [
        { opacity: 0, transform: `translateY(${distance}px)` },
        { opacity: 1, transform: "translateY(-2px)", offset: 0.76 },
        { opacity: 1, transform: "none" },
      ],
      { duration, easing: "cubic-bezier(.2,.7,.25,1)" }
    );
  }

  function clearCrop(): void {
    iconCrop?.destroy();
    iconCrop = null;
    crop = null;
    drag = null;
  }

  signal.addEventListener("abort", clearCrop, { once: true });

  function getMenu() {
    const root = region.querySelector<HTMLElement>("[data-note-appearance-menu]");
    const panel = root?.querySelector<HTMLElement>("[data-appearance-panel]");
    const toggle = root?.querySelector<HTMLButtonElement>("[data-appearance-toggle]");
    return root && panel && toggle ? { root, panel, toggle } : null;
  }

  function close(restoreFocus = false): boolean {
    const menu = getMenu();
    if (!menu || menu.panel.hidden) return false;

    panelVersion++;
    clearCrop();
    menu.panel.querySelector("details[open]")?.removeAttribute("open");
    menu.panel.hidden = true;
    setStatus("");
    menu.toggle.setAttribute("aria-expanded", "false");
    menu.toggle.classList.remove("icon-button_active");
    if (restoreFocus) {
      const trigger = mobileEntry
        ? region.querySelector<HTMLElement>("[data-note-menu-toggle]")
        : menu.toggle;
      trigger?.focus();
    }
    return true;
  }

  function setStatus(message: string, isError = false): void {
    const status = getMenu()?.panel.querySelector<HTMLElement>("[data-cover-status]");
    if (!status) return;
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("note-appearance-menu__status_error", isError);
  }

  function syncControls(): void {
    const panel = getMenu()?.panel;
    panel
      ?.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        "[data-cover-preset], [data-cover-choose], [data-cover-remove], [data-cover-apply], [data-cover-zoom], [data-icon-preset], [data-icon-choose], [data-icon-remove], [data-color-option]"
      )
      .forEach((control) => {
        control.disabled = busy;
      });
    if (busy) iconCrop?.lock();
    else iconCrop?.unlock();
  }

  function showScreen(screenName: string): void {
    const menu = getMenu();
    if (!menu) return;
    menu.panel.hidden = false;
    menu.toggle.setAttribute("aria-expanded", "true");
    menu.toggle.classList.add("icon-button_active");

    for (const screen of menu.panel.querySelectorAll<HTMLElement>("[data-appearance-screen]")) {
      screen.hidden = screen.dataset.appearanceScreen !== screenName;
    }

    const screen = menu.panel.querySelector<HTMLElement>("[data-appearance-screen]:not([hidden])");
    const focusTarget = screen?.querySelector<HTMLElement>(
      "[data-cover-canvas], [data-note-icon-crop], button:not([disabled])"
    );
    (focusTarget ?? menu.toggle).focus();
  }

  async function runCoverAction(
    action: (id: string, isCurrent: () => boolean) => Promise<void>
  ): Promise<void> {
    const menu = getMenu();
    const id = noteId;
    if (!menu || menu.root.hidden || menu.panel.hidden || !id || busy) return;

    const version = panelVersion;
    const isCurrent = () =>
      !signal.aborted &&
      noteId === id &&
      panelVersion === version &&
      menu.root === getMenu()?.root &&
      !menu.panel.hidden;

    busy = true;
    syncControls();
    setStatus("Обработка изображения…");
    try {
      await action(id, isCurrent);
    } catch (error) {
      if (isCurrent()) {
        setStatus(error instanceof Error ? error.message : "Не удалось изменить оформление", true);
      }
    } finally {
      busy = false;
      if (!signal.aborted) syncControls();
    }
  }

  function handleCoverClick(target: Element, menu: HTMLElement): boolean {
    const preset = target.closest<HTMLButtonElement>("[data-cover-preset]")?.dataset.coverPreset;
    if (preset) {
      const color = menu.querySelector<HTMLInputElement>("[data-cover-color]")?.value;
      void runCoverAction(async (_id, isCurrent) => {
        const response = await fetch(preset, { signal });
        if (!response.ok) throw new Error("Не удалось открыть готовую обложку");
        const svg = await response.text();
        const tint = APPEARANCE_COLORS.find((item) => item.color === color)?.color.slice(0, 7);
        const source = new Blob([svg.replace("#73B0FF", tint ?? "#73B0FF")], {
          type: "image/svg+xml",
        });
        const preview = await loadCoverCrop(source);
        if (isCurrent()) showCrop(preview);
      });
      return true;
    }

    if (target.closest("[data-cover-choose]")) {
      if (!busy) menu.querySelector<HTMLInputElement>("[data-cover-file]")?.click();
      return true;
    }

    if (target.closest("[data-cover-remove]")) {
      void runCoverAction(async (id, isCurrent) => {
        await saveNoteCover(id, null);
        if (isCurrent()) setStatus("Обложка удалена");
      });
      return true;
    }

    if (target.closest("[data-cover-apply]") && (crop || iconCrop)) {
      const selectedCrop = crop;
      const selectedIconCrop = iconCrop;
      void runCoverAction(async (id, isCurrent) => {
        const file = selectedCrop
          ? await encodeCoverCrop(selectedCrop)
          : await selectedIconCrop?.toFile(300);
        if (!file) throw new Error("Не удалось подготовить изображение");
        if (file.size > 5 * 1024 * 1024) throw new Error("После обрезки файл больше 5 МБ");
        if (!isCurrent()) return;
        if (selectedIconCrop) await saveNoteIcon(id, file);
        else await saveNoteCover(id, file);
        if (isCurrent()) {
          clearCrop();
          showScreen(selectedIconCrop ? "icon" : "cover");
          setStatus(selectedIconCrop ? "Иконка обновлена" : "Обложка обновлена");
        }
      });
      return true;
    }

    return false;
  }

  function handleClick(target: Element): boolean {
    const menu = getMenu();
    const mobile = target.closest<HTMLButtonElement>("[data-appearance-mobile]");
    if (menu && mobile && !mobile.hidden && !menu.root.hidden) {
      mobileEntry = true;
      showScreen("main");
      return true;
    }
    if (!menu || menu.root.hidden || !menu.root.contains(target)) {
      close();
      return false;
    }

    const clickedToggle = menu.toggle.contains(target);
    if (clickedToggle && close(true)) return true;
    if (clickedToggle) mobileEntry = false;
    const colorPicker = target.closest<HTMLDetailsElement>("[data-appearance-colors]");
    if (colorPicker) {
      const option = target.closest<HTMLButtonElement>("[data-color-option]");
      const field = colorPicker.querySelector<HTMLInputElement>("input");
      const label = colorPicker.querySelector<HTMLElement>("[data-color-label]");
      if (option && field && label && !busy) {
        field.value = option.dataset.colorOption ?? "";
        label.textContent = option.textContent?.trim() ?? "";
        colorPicker.querySelectorAll("[data-color-option]").forEach((item) => {
          item.setAttribute("aria-pressed", String(item === option));
        });
        colorPicker.open = false;
        colorPicker.querySelector("summary")?.focus();
      }
      return true;
    }
    menu.panel.querySelector("details[open]")?.removeAttribute("open");
    const iconId = target.closest<HTMLElement>("[data-icon-preset]")?.dataset.iconPreset;
    const background = menu.root.querySelector<HTMLInputElement>("[data-icon-color]")?.value;
    if (target.closest("[data-icon-choose]")) {
      if (!busy) menu.root.querySelector<HTMLInputElement>("[data-icon-file]")?.click();
      return true;
    }
    if ((iconId && background) || target.closest("[data-icon-remove]")) {
      void runCoverAction(async (id, isCurrent) => {
        await saveNoteIcon(id, iconId && background ? { id: iconId, background } : null);
        if (isCurrent()) setStatus(iconId ? "Иконка обновлена" : "Иконка удалена");
      });
      return true;
    }
    if (target.closest("[data-crop-back]")) {
      if (!busy) {
        const returnScreen = iconCrop ? "icon" : "cover";
        clearCrop();
        showScreen(returnScreen);
      }
      return true;
    }
    if (handleCoverClick(target, menu.root)) return true;

    const screenName = clickedToggle
      ? "main"
      : target.closest<HTMLButtonElement>("[data-appearance-open]")?.dataset.appearanceOpen;
    if (!screenName) return true;
    if (busy) return true;
    clearCrop();
    setStatus("");
    showScreen(screenName);
    return true;
  }

  function sync(note: ReadonlyState<NoteStateItem> | null): void {
    if (note?.id !== noteId) {
      close();
      noteId = note?.id;
    }
    const menu = getMenu();
    const canEdit = note?.isLoaded === true && (note.role === "owner" || note.role === "editor");
    const mobileAction = region.querySelector<HTMLButtonElement>("[data-appearance-mobile]");
    if (mobileAction) mobileAction.hidden = !canEdit;
    if (menu) {
      if (!canEdit) close();
      menu.root.hidden = !canEdit;
    }

    const icon = note?.icon ?? "";
    const header = note?.headerUrl ?? "";
    const appearance = region.querySelector<HTMLElement>("[data-note-appearance]");
    const iconElement = appearance?.querySelector<HTMLElement>("[data-appearance-icon]");
    const cover = appearance?.querySelector<HTMLImageElement>("[data-appearance-cover]");

    const iconUrl = note?.iconUrl;
    if (appearance) appearance.hidden = !icon && !iconUrl && !header;
    if (iconElement) {
      const existing = iconElement.querySelector("img");
      const changed =
        iconElement.hidden ||
        (iconUrl
          ? existing?.getAttribute("src") !== iconUrl
          : !!existing || iconElement.textContent !== icon);
      if (iconUrl) {
        const image = existing ?? document.createElement("img");
        if (image.getAttribute("src") !== iconUrl) image.src = iconUrl;
        image.alt = "";
        if (!existing) iconElement.replaceChildren(image);
      } else if (existing || iconElement.textContent !== icon) {
        iconElement.textContent = icon;
      }
      iconElement.style.backgroundColor = note?.iconBackground ?? "";
      iconElement.hidden = !icon && !iconUrl;
      if (changed && !iconElement.hidden) reveal(iconElement, 12, 440);
    }
    if (cover) {
      if (header && cover.getAttribute("src") !== header) cover.setAttribute("src", header);
      if (!header && cover.hasAttribute("src")) cover.removeAttribute("src");
      cover.hidden = !header;
    }

    const removeIcon = menu?.panel.querySelector<HTMLButtonElement>("[data-icon-remove]");
    if (removeIcon) removeIcon.hidden = !icon && !iconUrl;
    const removeCover = menu?.panel.querySelector<HTMLButtonElement>("[data-cover-remove]");
    if (removeCover) removeCover.hidden = !header;
    syncControls();
  }

  region.addEventListener(
    "load",
    ({ target }) => {
      if (
        target instanceof HTMLImageElement &&
        target.matches("[data-appearance-cover]") &&
        !target.hidden
      ) {
        reveal(target, 16, 580);
      }
    },
    { capture: true, signal }
  );

  function showCrop(selectedCrop: CoverCrop): void {
    const canvas = region.querySelector<HTMLCanvasElement>("[data-cover-canvas]");
    const zoom = region.querySelector<HTMLInputElement>("[data-cover-zoom]");
    const title = region.querySelector<HTMLElement>("[data-crop-title]");
    if (!canvas || !zoom || !title) return;
    title.textContent = "Предпросмотр шапки";
    drawCoverCrop(canvas, selectedCrop);
    crop = selectedCrop;
    zoom.value = "1";
    setStatus("");
    showScreen("crop");
  }

  region.addEventListener(
    "change",
    (event) => {
      const input = event.target;
      if (
        !(input instanceof HTMLInputElement) ||
        !input.matches("[data-cover-file], [data-icon-file]")
      )
        return;
      const isIcon = input.matches("[data-icon-file]");
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;

      void runCoverAction(async (_id, isCurrent) => {
        if (isIcon) {
          if (file.size > 5 * 1024 * 1024) throw new Error("Файл иконки больше 5 МБ");
          if (
            !/^(image\/(jpeg|png|webp))$/.test(file.type) &&
            (file.type || !/\.(jpe?g|png|webp)$/i.test(file.name))
          ) {
            throw new Error("Выберите изображение JPEG, PNG или WebP");
          }
          const canvas = getMenu()?.panel.querySelector<HTMLCanvasElement>("[data-note-icon-crop]");
          if (!canvas) return;
          const next = await AvatarCrop.open(canvas, file, "square");
          if (!isCurrent()) {
            next?.destroy();
            return;
          }
          if (!next) throw new Error("Не удалось открыть изображение");
          clearCrop();
          iconCrop = next;
          showScreen("icon-crop");
          setStatus("");
          return;
        }
        const selectedCrop = await loadCoverCrop(file);
        if (isCurrent()) showCrop(selectedCrop);
      });
    },
    { signal }
  );

  region.addEventListener(
    "input",
    (event) => {
      const input = event.target;
      if (
        !crop ||
        busy ||
        !(input instanceof HTMLInputElement) ||
        !input.matches("[data-cover-zoom]")
      )
        return;
      const canvas = region.querySelector<HTMLCanvasElement>("[data-cover-canvas]");
      if (!canvas) return;
      crop.zoom = input.valueAsNumber;
      drawCoverCrop(canvas, crop);
    },
    { signal }
  );

  region.addEventListener(
    "pointerdown",
    (event) => {
      const canvas = event.target;
      if (
        !crop ||
        busy ||
        !event.isPrimary ||
        event.button !== 0 ||
        !(canvas instanceof HTMLCanvasElement) ||
        !canvas.matches("[data-cover-canvas]")
      )
        return;
      canvas.setPointerCapture(event.pointerId);
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    },
    { signal }
  );

  region.addEventListener(
    "pointermove",
    (event) => {
      if (
        !crop ||
        busy ||
        drag?.pointerId !== event.pointerId ||
        !(event.target instanceof HTMLCanvasElement)
      )
        return;
      moveCoverCrop(event.target, crop, event.clientX - drag.x, event.clientY - drag.y);
      drag.x = event.clientX;
      drag.y = event.clientY;
    },
    { signal }
  );

  region.addEventListener(
    "lostpointercapture",
    (event) => {
      if (drag?.pointerId === event.pointerId) drag = null;
    },
    { signal }
  );

  region.addEventListener(
    "keydown",
    (event) => {
      const picker = getMenu()?.panel.querySelector<HTMLDetailsElement>(
        "[data-appearance-colors][open]"
      );
      if (event.key === "Escape" && picker) {
        event.preventDefault();
        picker.open = false;
        picker.querySelector("summary")?.focus();
        return;
      }
      const canvas = event.target;
      if (
        !crop ||
        busy ||
        !(canvas instanceof HTMLCanvasElement) ||
        !canvas.matches("[data-cover-canvas]")
      )
        return;
      const step = event.shiftKey ? 20 : 5;
      const x = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const y = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      if (!x && !y) return;
      event.preventDefault();
      moveCoverCrop(canvas, crop, x, y);
    },
    { signal }
  );

  return { close, handleClick, sync };
}
