import pdfMake from "pdfmake/build/pdfmake";

import comfortaaRegular from "@/assets/fonts/pdf/Comfortaa-Regular.ttf?inline";
import comfortaaBold from "@/assets/fonts/pdf/Comfortaa-Bold.ttf?inline";

import nunitoRegular from "@/assets/fonts/pdf/Nunito-Regular.ttf?inline";
import nunitoBold from "@/assets/fonts/pdf/Nunito-Bold.ttf?inline";
import nunitoItalic from "@/assets/fonts/pdf/Nunito-Italic.ttf?inline";
import nunitoBoldItalic from "@/assets/fonts/pdf/Nunito-BoldItalic.ttf?inline";

/** Извлекает данные шрифта в формате Base64 из Data URL. */
function getFontBase64(dataUrl: string): string {
  const separator = dataUrl.indexOf(",");

  if (separator === -1) {
    throw new Error("Некорректный формат данных шрифта");
  }

  return dataUrl.slice(separator + 1);
}

pdfMake.addVirtualFileSystem({
  "Comfortaa-Regular.ttf": getFontBase64(comfortaaRegular),
  "Comfortaa-Bold.ttf": getFontBase64(comfortaaBold),
  "Nunito-Regular.ttf": getFontBase64(nunitoRegular),
  "Nunito-Bold.ttf": getFontBase64(nunitoBold),
  "Nunito-Italic.ttf": getFontBase64(nunitoItalic),
  "Nunito-BoldItalic.ttf": getFontBase64(nunitoBoldItalic),
});

pdfMake.addFonts({
  Comfortaa: {
    normal: "Comfortaa-Regular.ttf",
    bold: "Comfortaa-Bold.ttf",
    italics: "Nunito-Italic.ttf",
    bolditalics: "Nunito-BoldItalic.ttf",
  },
  Nunito: {
    normal: "Nunito-Regular.ttf",
    bold: "Nunito-Bold.ttf",
    italics: "Nunito-Italic.ttf",
    bolditalics: "Nunito-BoldItalic.ttf",
  },
});

export default pdfMake;
