import type { Style, StyleDictionary } from "pdfmake/interfaces";

/** Цветовая палитра PDF-документа в светлой теме BNN. */
export const PDF_COLORS = {
  background: "#FFFFFF",
  backgroundSoft: "#F2F7FD",
  text: "#0F2140",
  textSecondary: "#57647B",
  accent: "#73B0FF",
  accentSoft: "#99C5FF",
  link: "#3979C7",
  border: "#E6EEF7",
} as const;

/** Базовые параметры текста PDF-документа. */
export const PDF_DEFAULT_STYLE: Style = {
  font: "Nunito",
  fontSize: 12,
  lineHeight: 1.4,
  color: PDF_COLORS.text,
};

/** Именованные стили элементов PDF-документа. */
export const PDF_STYLES = {
  noteTitle: {
    font: "Comfortaa",
    fontSize: 26,
    bold: true,
    lineHeight: 1.2,
    margin: [0, 0, 0, 12],
  },

  tag: {
    font: "Comfortaa",
    fontSize: 10,
    lineHeight: 1,
    color: PDF_COLORS.text,
    noWrap: true,
  },

  heading: {
    font: "Comfortaa",
    fontSize: 20,
    bold: true,
    lineHeight: 1.2,
    margin: [0, 16, 0, 8],
  },

  subtitle: {
    font: "Comfortaa",
    fontSize: 16,
    bold: true,
    lineHeight: 1.2,
    margin: [0, 12, 0, 6],
  },

  paragraph: {
    margin: [0, 0, 0, 6],
  },

  quote: {
    italics: true,
    color: PDF_COLORS.textSecondary,
  },

  cardTitle: {
    font: "Comfortaa",
    fontSize: 12,
    lineHeight: 1.2,
    color: PDF_COLORS.text,
    margin: [0, 2, 0, 2],
  },

  cardMeta: {
    fontSize: 10,
    lineHeight: 1.1,
    color: PDF_COLORS.textSecondary,
  },

  checklist: {
    margin: [0, 0, 0, 6],
  },

  list: {
    margin: [0, 0, 0, 6],
  },

  image: {
    margin: [0, 6, 0, 12],
  },

  attachment: {
    color: PDF_COLORS.link,
    decoration: "underline",
    margin: [0, 4, 0, 8],
  },

  attachmentUnavailable: {
    italics: true,
    color: PDF_COLORS.textSecondary,
    margin: [0, 0, 0, 6],
  },
} satisfies StyleDictionary;
