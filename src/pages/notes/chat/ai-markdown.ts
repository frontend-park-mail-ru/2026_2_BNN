export type AIMessageBlock =
  | { type: "heading" | "subtitle" | "quote" | "text" | "numbered" | "bulleted"; text: string }
  | { type: "checklist"; checked: boolean; text: string }
  | { type: "code"; language?: string; text: string }
  | { type: "table"; rows: string[][]; text: "" };

/** Проверяет, что ответ содержит непустой массив допустимых блоков сообщения. */
export function validBlocks(value: unknown): value is AIMessageBlock[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((block) => {
      if (typeof block?.text !== "string") return false;
      switch (block.type) {
        case "table":
          return (
            block.text === "" &&
            Array.isArray(block.rows) &&
            block.rows.length > 0 &&
            block.rows.every(
              (row: unknown) =>
                Array.isArray(row) && row.length && row.every((cell) => typeof cell === "string")
            )
          );
        case "checklist":
          return typeof block.checked === "boolean";
        case "code":
          return block.language === undefined || typeof block.language === "string";
        default:
          return ["heading", "subtitle", "quote", "text", "numbered", "bulleted"].includes(
            block.type
          );
      }
    })
  );
}

function inline(text: string, plain = false): string {
  const tokens: string[] = [];
  const protect = (value: string) => "\x00" + (tokens.push(value) - 1) + "\x00";
  const restore = (value: string) =>
    value
      .split("\x00")
      .map((part, index) => (index % 2 === 0 ? part : tokens[Number(part)]))
      .join("");
  const protectedText = text
    .replaceAll("\x00", "\uFFFD")
    .replace(/\x60([^\x60\n]+)\x60|\\([*_~\\])/g, (_, code, escaped) => protect(code ?? escaped))
    // В подписи ссылки допустимы стили, в адресе символы Markdown остаются буквальными.
    .replace(
      /!?\[([^\]\n]*)\]\(([^)\n]+)\)/g,
      (_, label, url) => label + " (" + protect(restore(url)) + ")"
    );
  const styled = protectedText
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => "\uE000" + (a ?? b) + "\uE001")
    .replace(/~~(.+?)~~/g, "\uE006$1\uE007")
    .replace(
      /(?<!\*)\*([^*\n]+)\*(?!\*)|(?<!\w)_([^_\n]+)_(?!\w)/g,
      (_, a, b) => "\uE002" + (a ?? b) + "\uE003"
    );
  return restore(plain ? styled.replace(/[\uE000-\uE007]/g, "") : styled);
}
function cells(line: string) {
  return line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((s) => s.trim().replace(/\\\|/g, "|"));
}

// Черновик строится заново из накопленного текста, включая незакрытый блок кода.
/** Разбирает поддерживаемую разметку сообщения на блоки. */
export function parseMarkdown(source: string): AIMessageBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const result: AIMessageBlock[] = [];
  let paragraph: string[] = [];
  let paragraphType: "quote" | "text" = "text";
  function flush() {
    if (paragraph.length) result.push({ type: paragraphType, text: inline(paragraph.join("\n")) });
    paragraph = [];
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(\x60{3,}|~{3,})\s*(\S*)/);
    if (fence) {
      flush();
      const code: string[] = [];
      const closing = new RegExp("^\\s*" + fence[1][0] + "{" + fence[1].length + ",}\\s*$");
      while (++i < lines.length && !closing.test(lines[i])) code.push(lines[i]);
      result.push({ type: "code", text: code.join("\n"), language: fence[2] || undefined });
      continue;
    }
    const next = lines[i + 1] ?? "";
    if (line.includes("|") && next.includes("|") && cells(next).every((s) => /^:?-+:?$/.test(s))) {
      flush();
      const rows = [cells(line)];
      i++;
      while (lines[i + 1]?.includes("|")) rows.push(cells(lines[++i]));
      result.push({
        type: "table",
        text: "",
        rows: rows.map((row) => row.map((cell) => inline(cell, true))),
      });
      continue;
    }
    const quote = /^\s*>/.test(line);
    const body = line.replace(/^\s*(?:>\s*)+/, "");
    const heading = body.match(/^\s*(#{1,6})\s+(.+)/);
    const list = body.match(/^\s*([-+*]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)/);
    if (!body.trim()) {
      flush();
      continue;
    }
    if (!heading && !list && body.trim() !== "---") {
      const type = quote ? "quote" : "text";
      if (paragraphType !== type) flush();
      paragraphType = type;
      paragraph.push(body);
      continue;
    }
    flush();
    if (heading)
      result.push({
        type: heading[1].length <= 2 ? "heading" : "subtitle",
        text: inline(heading[2]),
      });
    else if (list) {
      const text = inline(list[3]);
      if (list[2] !== undefined) result.push({ type: "checklist", checked: list[2] !== " ", text });
      else result.push({ type: /^\d/.test(list[1]) ? "numbered" : "bulleted", text });
    } else result.push({ type: quote ? "quote" : "text", text: inline(body) });
  }
  flush();
  return result;
}
