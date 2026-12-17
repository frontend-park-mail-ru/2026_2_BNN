import type { Call } from "./ai-stream";
import { getNote } from "./selectors";

const reads: Record<string, string> = {
  list_notes: "Список заметок",
  get_note: "Чтение заметки",
  search_notes: "Поиск",
  list_open_tasks: "Открытые задачи",
  list_favorites: "Избранное",
  list_notifications: "Уведомления",
  list_tags: "Список тегов",
};
export function needsApproval(call: Call): boolean {
  return !Object.prototype.hasOwnProperty.call(reads, call.name);
}
export function describe(call: Call): string {
  try {
    const a = JSON.parse(call.arguments || "{}");
    const id = a.note_id || a.parent_note_id;
    const note = id ? " · " + (getNote(id)?.title || "Заметка " + id) : "";
    const preview = a.markdown ? "\n" + a.markdown : "";
    switch (call.name) {
      case "search_notes":
        return "Поиск «" + a.query + "»";
      case "create_note":
        return (
          (a.parent_note_id ? "Создать подзаметку" : "Создать заметку") +
          " «" +
          a.title +
          "»" +
          note +
          preview
        );
      case "add_blocks":
        return "Добавить в заметку" + note + preview;
      case "update_block":
        return "Заменить блок. Прежний текст будет удалён" + note + preview;
      case "set_checklist_items": {
        const checked = a.items.filter((item: { checked: boolean }) => item.checked).length;
        return (
          "Отметить пунктов: " + checked + ", снять отметок: " + (a.items.length - checked) + note
        );
      }
      case "create_tag":
        return "Создать тег «" + a.name + "»";
      case "add_note_tag":
        return "Добавить тег «" + a.tag + "»" + note;
      case "remove_note_tag":
        return "Снять тег «" + a.tag + "»" + note;
      default:
        return needsApproval(call)
          ? "Действие: " + call.name + "\n" + call.arguments
          : reads[call.name] + note;
    }
  } catch {
    return "Действие: " + call.name + "\n" + call.arguments;
  }
}
