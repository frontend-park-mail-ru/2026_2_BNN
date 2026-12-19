import { TAG_PALETTE } from "@/domain/tags";

export const NOTE_COVER_PRESETS = [
  { id: "lagoon", label: "Лагуна" },
  { id: "dunes", label: "Дюны" },
  { id: "arches", label: "Арки" },
  { id: "pebbles", label: "Галька" },
  { id: "ribbon", label: "Лента" },
  { id: "terraces", label: "Террасы" },
  { id: "tide", label: "Прилив" },
  { id: "halo", label: "Ореол" },
  { id: "folds", label: "Складки" },
  { id: "islands", label: "Острова" },
  { id: "vault", label: "Свод" },
  { id: "petals", label: "Лепестки" },
].map((preset) => ({ ...preset, src: `/assets/note-covers/${preset.id}.svg` }));

const ICONS = [
  ["file", "Файл"],
  ["heart", "Сердце"],
  ["important", "Важно"],
  ["check", "Готово"],
  ["dumbbell", "Спорт"],
  ["palette", "Рисование"],
  ["clapperboard", "Кино"],
  ["music", "Музыка"],
  ["book", "Чтение"],
  ["camera", "Фото"],
  ["gamepad", "Игры"],
  ["chef-hat", "Кулинария"],
  ["star", "Звезда"],
  ["rocket", "Ракета"],
  ["bulb", "Идея"],
  ["coffee", "Кофе"],
  ["leaf", "Природа"],
  ["briefcase", "Работа"],
  ["code", "Программирование"],
  ["graduation", "Учёба"],
  ["mountains", "Путешествия"],
  ["gift", "Подарок"],
  ["home", "Дом"],
  ["pin", "Место"],
];

export const NOTE_ICON_PRESETS = ICONS.map(([id, label]) => ({
  id,
  label,
  src: `/assets/icons/notes/${id}.svg`,
}));

const COLOR_IDS = [
  "blue",
  "mint",
  "green",
  "yellow",
  "orange",
  "coral",
  "pink",
  "lavender",
  "gray",
];
export const APPEARANCE_COLORS = TAG_PALETTE.map((item, index) => ({
  ...item,
  id: COLOR_IDS[index],
}));
