import fs from "fs";
import path from "path";
import Handlebars from "handlebars";
import { minify } from "terser";

const templatesDir = path.join(__dirname, "../src/templates");
const partialsDir = path.join(templatesDir, "partials");
const outputFile = path.join(__dirname, "../public/templates.compiled.js");

/**
 * Компилирует все `.hbs`-файлы из каталога в JS-выражения Handlebars.
 *
 * @param dir Путь к директории с шаблонами.
 * @param namespace Пространство, куда складываются функции шаблонов.
 * @returns Список JS-строк присваивания скомпилированных шаблонов.
 */
function compileDir(dir: string, namespace: string): string[] {
  const names = new Set<string>();
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".hbs"))
    .sort()
    .map((file) => {
      const name = path.basename(file, ".hbs");
      if (names.has(name)) {
        throw new Error(`Повторяется имя шаблона в ${namespace}: ${file}`);
      }
      names.add(name);
      const source = fs.readFileSync(path.join(dir, file), "utf-8");
      // Отступы вложенных partial не должны попадать в многострочные значения textarea.
      const precompiled = Handlebars.precompile(source, { preventIndent: true });

      return `${namespace}["${name}"] = Handlebars.template(${precompiled});`;
    });
}

const templates = compileDir(path.join(templatesDir, "pages"), "Handlebars.templates");
const partials = compileDir(partialsDir, "Handlebars.partials");

const output = `(function () {
  Handlebars.templates = Handlebars.templates || {};
  Handlebars.partials = Handlebars.partials || {};
  ${templates.join("\n  ")}
  ${partials.join("\n  ")}
})();\n`;

async function writeTemplates(): Promise<void> {
  let code = output;
  if (process.argv.includes("--minify")) {
    const result = await minify(output);
    if (!result.code) throw new Error("Terser вернул пустой файл шаблонов");
    code = result.code;
    console.log(
      `templates.compiled.js: ${Buffer.byteLength(output)} → ${Buffer.byteLength(code)} байт`
    );
  }
  fs.writeFileSync(outputFile, code, "utf-8");
  console.log(`Скомпилировано шаблонов: ${templates.length}, партиалов: ${partials.length}`);
}

void writeTemplates().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
