import type { ReadonlyState } from "@/flux/base-store";
import type { NoteStateItem } from "@/flux/notes/note-action-types";
import { NOTE_COVER_PRESETS } from "../../../domain/notes/cover-presets";
import { TAG_PALETTE } from "@/domain/tags";
import { AvatarCrop } from "@/pages/profile/avatar-crop";
import { saveNoteCover, saveNoteIcon } from "@/flux/notes/note-actions";
/** Управляет панелью оформления и обновляет её независимо от DOM редактора. */
export function mountNoteAppearance(region: HTMLElement, signal: AbortSignal) {
  let noteId: string | undefined;
  let currentNote: ReadonlyState<NoteStateItem> | null = null;
  let pendingCover: { element: HTMLImageElement; key: string } | null = null;
  let panelVersion = 0;
  let busy = false;
  let crop: { editor: AvatarCrop; kind: "icon" | "cover" } | null = null;
  let mobileEntry = false;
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
    crop?.editor.destroy();
    crop = null;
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
    menu.root.querySelector<HTMLDialogElement>("[data-appearance-remove-dialog][open]")?.close();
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
        "[data-cover-preset], [data-cover-choose], [data-cover-remove], [data-cover-apply], [data-icon-preset], [data-icon-choose], [data-icon-remove], [data-color-option]"
      )
      .forEach((control) => {
        control.disabled = busy;
      });
    if (busy) crop?.editor.lock();
    else crop?.editor.unlock();
  }

  function setPickerColor(picker: HTMLElement | null | undefined, color: string): void {
    const field = picker?.querySelector<HTMLInputElement>("input");
    const label = picker?.querySelector<HTMLElement>("[data-color-label]");
    const choice = TAG_PALETTE.find((item) => item.color === color);
    if (!field || !label || !choice) return;
    field.value = choice.color;
    label.textContent = choice.label;
    picker?.querySelectorAll<HTMLButtonElement>("[data-color-option]").forEach((item) => {
      item.setAttribute("aria-pressed", String(item.dataset.colorOption === color));
    });
  }

  function syncCoverImage(
    image: HTMLImageElement,
    presetId: string | undefined,
    color: string | undefined,
    header: string
  ): void {
    const preset = NOTE_COVER_PRESETS.find(({ id }) => id === presetId);
    const key = preset ? `${preset.id}:${color ?? ""}` : header;
    image.classList.toggle("note-appearance__cover_preset", Boolean(preset));
    image.hidden = !key;
    if (pendingCover?.element === image && pendingCover.key === key) return;
    pendingCover = null;
    if (image.dataset.coverKey === key) return;
    if (!preset || !color) {
      image.dataset.coverKey = key;
      const source = header || preset?.src;
      if (source) image.src = source;
      else image.removeAttribute("src");
      return;
    }

    const request = { element: image, key };
    pendingCover = request;
    void fetch(preset.src, { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Не удалось загрузить обложку");
        const svg = (await response.text())
          .replace('fill="white"', 'fill="none"')
          .replace("#73B0FF", color.slice(0, 7));
        if (pendingCover !== request || signal.aborted || !region.contains(image)) return;
        image.dataset.coverKey = key;
        image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      })
      .catch(() => {
        if (
          pendingCover === request &&
          !signal.aborted &&
          region.contains(image) &&
          !image.hasAttribute("src")
        ) {
          image.src = preset.src;
        }
      })
      .finally(() => {
        if (pendingCover === request) pendingCover = null;
      });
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
    const color = menu.querySelector<HTMLInputElement>("[data-cover-color]")?.value;
    if (preset && color) {
      void runCoverAction(async (id, isCurrent) => {
        await saveNoteCover(id, { preset_id: preset, color });
        if (isCurrent()) setStatus("Обложка обновлена");
      });
      return true;
    }

    if (target.closest("[data-cover-choose]")) {
      if (!busy) menu.querySelector<HTMLInputElement>("[data-cover-file]")?.click();
      return true;
    }

    if (target.closest("[data-cover-apply]") && crop) {
      const { editor, kind } = crop;
      void runCoverAction(async (id, isCurrent) => {
        const file = await editor.toFile(kind === "icon" ? 300 : 1500);
        if (!file) throw new Error("Не удалось подготовить изображение");
        if (file.size > 5 * 1024 * 1024) throw new Error("После обрезки файл больше 5 МБ");
        if (!isCurrent()) return;
        if (kind === "icon") await saveNoteIcon(id, file);
        else await saveNoteCover(id, file);
        if (isCurrent()) {
          clearCrop();
          showScreen(kind);
          setStatus(kind === "icon" ? "Иконка обновлена" : "Обложка обновлена");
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

    const removeDialog = menu.root.querySelector<HTMLDialogElement>(
      "[data-appearance-remove-dialog]"
    );
    if (removeDialog?.open) {
      if (target === removeDialog || target.closest("[data-appearance-remove-cancel]")) {
        removeDialog.close();
      } else if (target.closest("[data-appearance-remove-confirm]")) {
        const isIcon = removeDialog.dataset.kind === "icon";
        removeDialog.close();
        void runCoverAction(async (id, isCurrent) => {
          if (isIcon) await saveNoteIcon(id, null);
          else await saveNoteCover(id, null);
          if (isCurrent()) setStatus(isIcon ? "Иконка удалена" : "Шапка удалена");
        });
      }
      return true;
    }

    const removeButton = target.closest("[data-icon-remove], [data-cover-remove]");
    if (removeButton && removeDialog && !busy) {
      const isIcon = removeButton.matches("[data-icon-remove]");
      removeDialog.dataset.kind = isIcon ? "icon" : "cover";
      removeDialog.querySelector("h2")!.textContent = isIcon
        ? "Убрать иконку заметки?"
        : "Убрать шапку заметки?";
      removeDialog.showModal();
      return true;
    }

    const clickedToggle = menu.toggle.contains(target);
    if (clickedToggle && close(true)) return true;
    if (clickedToggle) mobileEntry = false;
    const colorPicker = target.closest<HTMLDetailsElement>("[data-appearance-colors]");
    if (colorPicker) {
      const option = target.closest<HTMLButtonElement>("[data-color-option]");
      const field = colorPicker.querySelector<HTMLInputElement>("input");
      const color = option?.dataset.colorOption;
      if (color && field && !busy) {
        colorPicker.open = false;
        colorPicker.querySelector("summary")?.focus();
        const isIcon = field.matches("[data-icon-color]");
        const presetId = isIcon ? currentNote?.iconPresetId : currentNote?.coverPresetId;
        const hasCustomImage = isIcon
          ? currentNote?.iconUrl || currentNote?.icon
          : currentNote?.headerUrl;
        if (!presetId && hasCustomImage) {
          setStatus(
            isIcon
              ? "Цвет фона доступен только для готовых иконок"
              : "Цвет можно менять только у готовых шапок",
            true
          );
        } else if (presetId) {
          if (field.value === color) return true;
          void runCoverAction(async (id, isCurrent) => {
            if (isIcon) await saveNoteIcon(id, { id: presetId, background: color });
            else await saveNoteCover(id, { preset_id: presetId, color });
            if (isCurrent()) setStatus("Цвет обновлён");
          });
        } else {
          setPickerColor(colorPicker, color);
          setStatus("");
        }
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
    if (iconId && background) {
      void runCoverAction(async (id, isCurrent) => {
        await saveNoteIcon(id, { id: iconId, background });
        if (isCurrent()) setStatus("Иконка обновлена");
      });
      return true;
    }
    if (target.closest("[data-crop-back]")) {
      if (!busy) {
        const returnScreen = crop?.kind ?? "cover";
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
    currentNote = note;
    const noteChanged = note?.id !== noteId;
    if (noteChanged) {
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
      for (const [field, color] of [
        ["[data-icon-color]", note?.iconBackground],
        ["[data-cover-color]", note?.coverColor],
      ] as const) {
        if (color || noteChanged) {
          setPickerColor(
            menu.panel.querySelector(field)?.closest("[data-appearance-colors]"),
            color ?? TAG_PALETTE[0].color
          );
        }
      }
    }

    const header = note?.headerUrl ?? "";
    const appearance = region.querySelector<HTMLElement>("[data-note-appearance]");
    const iconElement = appearance?.querySelector<HTMLElement>("[data-appearance-icon]");
    const cover = appearance?.querySelector<HTMLImageElement>("[data-appearance-cover]");

    const iconUrl = note?.iconUrl;
    if (appearance) appearance.hidden = !iconUrl && !header && !note?.coverPresetId;
    if (iconElement) {
      const existing = iconElement.querySelector("img");
      const changed =
        iconElement.hidden ||
        (iconUrl
          ? existing?.getAttribute("src") !== iconUrl
          : !!existing || !!iconElement.textContent);
      if (iconUrl) {
        const image = existing ?? document.createElement("img");
        if (image.getAttribute("src") !== iconUrl) image.src = iconUrl;
        image.alt = "";
        image.classList.toggle("note-preset-icon", Boolean(note?.iconPresetId));
        if (!existing) iconElement.replaceChildren(image);
      } else if (existing || iconElement.textContent) {
        iconElement.textContent = "";
      }
      if (note?.iconBackground && note.iconPresetId) {
        iconElement.style.setProperty("--icon-background", note.iconBackground);
      } else {
        iconElement.style.removeProperty("--icon-background");
      }
      iconElement.classList.toggle(
        "note-appearance__icon_photo",
        Boolean(iconUrl && !note?.iconPresetId)
      );
      iconElement.hidden = !iconUrl;
      if (changed && !iconElement.hidden) reveal(iconElement, 12, 440);
    }
    if (cover) syncCoverImage(cover, note?.coverPresetId, note?.coverColor, header);

    const removeIcon = menu?.panel.querySelector<HTMLButtonElement>("[data-icon-remove]");
    if (removeIcon) removeIcon.hidden = !iconUrl;
    const removeCover = menu?.panel.querySelector<HTMLButtonElement>("[data-cover-remove]");
    if (removeCover) removeCover.hidden = !header && !note?.coverPresetId;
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

  async function openCrop(
    source: Blob,
    kind: "icon" | "cover",
    isCurrent: () => boolean
  ): Promise<void> {
    const canvas = getMenu()?.panel.querySelector<HTMLCanvasElement>(
      kind === "icon" ? "[data-note-icon-crop]" : "[data-cover-canvas]"
    );
    if (!canvas) return;
    const editor = await AvatarCrop.open(canvas, source, kind === "icon" ? "square" : "cover");
    if (!isCurrent()) {
      editor?.destroy();
      return;
    }
    if (!editor) throw new Error("Не удалось открыть изображение");
    clearCrop();
    crop = { editor, kind };
    setStatus("");
    showScreen(kind === "icon" ? "icon-crop" : "crop");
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
        if (file.size > 5 * 1024 * 1024) throw new Error("Файл изображения больше 5 МБ");
        const supported = file.type
          ? /^image\/(jpeg|png|webp)$/.test(file.type)
          : /\.(jpe?g|png|webp)$/i.test(file.name);
        if (!supported) throw new Error("Выберите изображение JPEG, PNG или WebP");
        await openCrop(file, isIcon ? "icon" : "cover", isCurrent);
      });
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
    },
    { signal }
  );

  return { close, handleClick, sync };
}
