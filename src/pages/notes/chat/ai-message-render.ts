import { renderInlineHtml } from "../editor/text/inline-format";
import { parseMarkdown, validBlocks, type AIMessageBlock } from "./ai-markdown";

function copyButton(label: string, text: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ai-action secondary";
  button.classList.add("thread-copy");
  button.ariaLabel = label;
  button.dataset.tooltip = label;
  button.setAttribute("aria-live", "polite");
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Скопировано";
    } catch {
      button.textContent = "Ошибка копирования";
    }
    window.setTimeout(() => {
      button.textContent = "";
    }, 1600);
  };
  return button;
}
function renderBlocks(root: HTMLElement, blocks: AIMessageBlock[], copy: boolean) {
  let list: HTMLElement | undefined;
  let previous = "";
  for (const block of blocks) {
    if (block.type !== previous) list = undefined;
    previous = block.type;
    switch (block.type) {
      case "code": {
        const box = document.createElement("section");
        const bar = document.createElement("footer");
        bar.append(block.language || "Код");
        if (copy) bar.append(copyButton("Копировать код", block.text));
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = block.text;
        pre.append(code);
        box.append(bar, pre);
        root.append(box);
        break;
      }
      case "table": {
        const wrap = document.createElement("section");
        const table = document.createElement("table");
        const head = table.createTHead(),
          body = table.createTBody();
        block.rows.forEach((row, index) => {
          const tr = (index ? body : head).insertRow();
          for (const value of row) {
            const cell = document.createElement(index ? "td" : "th");
            cell.textContent = value;
            tr.append(cell);
          }
        });
        wrap.append(table);
        root.append(wrap);
        break;
      }
      case "numbered":
      case "bulleted":
      case "checklist": {
        if (!list) {
          list = document.createElement(block.type === "numbered" ? "ol" : "ul");
          root.append(list);
        }
        const item = document.createElement("li");
        item.innerHTML = renderInlineHtml(block.text);
        if (block.type === "checklist") {
          list.className = "tasks";
          const input = document.createElement("input");
          input.type = "checkbox";
          input.disabled = true;
          input.checked = block.checked;
          item.prepend(input);
        }
        list.append(item);
        break;
      }
      default: {
        const tags = { heading: "h2", subtitle: "h3", quote: "blockquote", text: "p" };
        const node = document.createElement(tags[block.type]);
        node.innerHTML = renderInlineHtml(block.text);
        root.append(node);
      }
    }
  }
}
/** Отображает разметку ответа ассистента в DOM. */
export function renderMarkdown(content: string, blocks?: AIMessageBlock[], copy = false) {
  const root = document.createElement("article");
  root.className = "ai-markdown";
  try {
    renderBlocks(root, validBlocks(blocks) ? blocks : parseMarkdown(content), copy);
    if (!root.childElementCount) root.textContent = content;
  } catch {
    root.textContent = content;
  }
  if (copy) root.append(copyButton("Копировать ответ", content));
  return root;
}
