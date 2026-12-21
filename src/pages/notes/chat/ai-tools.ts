import type { Call } from "./ai-stream";
import {
  NOTE_ICON_PRESETS,
  NOTE_COVER_PRESETS,
  APPEARANCE_COLORS,
} from "@/domain/notes/cover-presets";
import { getNote, getTags } from "../selectors";

const reads: Record<string, string> = {
  list_notes: "Список заметок",
  get_note: "Чтение заметки",
  search_notes: "Поиск",
  list_open_tasks: "Открытые задачи",
  list_favorites: "Избранное",
  list_notifications: "Уведомления",
  list_schedule: "Просмотр календаря",
  get_note_schedule: "Дата и напоминания заметки",
  list_tags: "Список тегов",
};
/** Определяет, нужно ли подтверждение пользователя для вызова инструмента. */
export function needsApproval(call: Call): boolean {
  return !Object.prototype.hasOwnProperty.call(reads, call.name);
}

function dateLabel(value: string, zone?: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  try {
    return date.toLocaleString("ru-RU", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: zone,
    });
  } catch {
    return value;
  }
}

function reminderLabel(minutes: number): string {
  if (minutes === 0) return "в момент события";
  return (minutes > 0 ? "за " : "через ") + Math.abs(minutes) + " мин";
}

/** Формирует описание вызова инструмента по его аргументам. */
export function describe(call: Call): string {
  try {
    const a = JSON.parse(call.arguments || "{}");
    const id = a.note_id || a.parent_note_id;
    const note = id ? " · " + (getNote(id)?.title || "Заметка " + id) : "";

    const color =
      a.color &&
      (APPEARANCE_COLORS.find(
        (item) => item.id === a.color || item.color === String(a.color).toUpperCase()
      )?.label ??
        a.color);
    const tint = color ? " · " + color : "";
    const tag = a.tag && (getTags().find((item) => item.id === a.tag)?.name ?? a.tag);
    switch (call.name) {
      case "list_schedule":
        return (
          reads.list_schedule +
          (a.from && a.to ? " · " + dateLabel(a.from) + " — " + dateLabel(a.to) : "")
        );
      case "delete_block": {
        const block = getNote(id)?.blocks.find((item) => item.id === a.block_id);
        const text = block?.content.text?.trim();
        return "Удалить блок " + (text ? "«" + text.slice(0, 80) + "»" : a.block_id) + note;
      }
      case "rename_note":
        return "Переименовать заметку" + note + " → «" + a.title + "»";
      case "set_note_icon":
      case "set_note_cover": {
        const icon = call.name === "set_note_icon";
        const presets = icon ? NOTE_ICON_PRESETS : NOTE_COVER_PRESETS;
        const label = presets.find((item) => item.id === a.preset)?.label ?? a.preset;
        return (icon ? "Установить иконку" : "Установить шапку") + " «" + label + "»" + tint + note;
      }
      case "remove_note_icon":
        return "Убрать иконку" + note;
      case "remove_note_cover":
        return "Убрать шапку" + note;
      case "set_favorite":
        return (a.favorite ? "Добавить в избранное" : "Убрать из избранного") + note;
      case "update_tag":
        return "Изменить тег «" + tag + "»" + (a.name ? " → «" + a.name + "»" : "") + tint;
      case "delete_tag":
        return "Удалить тег «" + tag + "» со всех заметок";
      case "schedule_note": {
        const when = dateLabel(a.at, a.time_zone) + (a.time_zone ? " (" + a.time_zone + ")" : "");
        const reminders = Array.isArray(a.reminders)
          ? " · " +
            (a.reminders.length
              ? "Напомнить " + a.reminders.map(reminderLabel).join(", ")
              : "Без напоминаний")
          : "";
        return "Запланировать" + note + " · " + when + reminders;
      }
      case "unschedule_note":
        return "Убрать из календаря вместе с напоминаниями" + note;
      case "search_notes":
        return "Поиск «" + a.query + "»";
      case "create_note":
        return (
          (a.parent_note_id ? "Создать подзаметку" : "Создать заметку") +
          " «" +
          a.title +
          "»" +
          note
        );
      case "add_blocks":
        return "Добавить в заметку" + note;
      case "update_block":
        return "Заменить блок. Прежний текст будет удалён" + note;
      case "set_checklist_items": {
        const checked = a.items.filter((item: { checked: boolean }) => item.checked).length;
        return (
          "Отметить пунктов: " + checked + ", снять отметок: " + (a.items.length - checked) + note
        );
      }
      case "create_tag":
        return "Создать тег «" + a.name + "»" + tint;
      case "add_note_tag":
        return "Добавить тег «" + tag + "»" + note;
      case "remove_note_tag":
        return "Снять тег «" + tag + "»" + note;
      default:
        return needsApproval(call)
          ? "Действие: " + call.name + "\n" + call.arguments
          : reads[call.name] + note;
    }
  } catch {
    return "Действие: " + call.name + "\n" + call.arguments;
  }
}
