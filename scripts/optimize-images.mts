import { Buffer } from "node:buffer";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { optimize } from "svgo";
import { normalizePath, type Plugin } from "vite";

const rasterFormats = new Set([".avif", ".jpeg", ".jpg", ".png", ".webp"]);

async function optimizeImage(filename: string, relativeName: string) {
  const extension = path.extname(filename).toLowerCase();
  if (extension !== ".svg" && !rasterFormats.has(extension)) return;

  const original = await readFile(filename);
  let optimized: Buffer;

  if (extension === ".svg") {
    const result = optimize(original.toString("utf8"), {
      path: filename,
      plugins: [
        "removeComments",
        "removeMetadata",
        "cleanupAttrs",
        { name: "convertPathData", params: { floatPrecision: 4 } },
      ],
    });
    optimized = Buffer.from(result.data);
  } else {
    const image = sharp(original);
    const { pages } = await image.metadata();
    if ((pages ?? 1) > 1) return;

    image.autoOrient();
    if (relativeName === "assets/images/background-dark.webp") {
      image.resize({ width: 1920, withoutEnlargement: true });
    }

    switch (extension) {
      case ".webp":
        image.webp({ quality: 80, effort: 6 });
        break;
      case ".avif":
        image.avif({ quality: 55, effort: 6 });
        break;
      case ".png":
        image.png({ compressionLevel: 9, adaptiveFiltering: true });
        break;
      default:
        image.jpeg({ quality: 85, mozjpeg: true });
    }
    optimized = await image.toBuffer();
  }

  const finalBytes = Math.min(original.length, optimized.length);
  if (optimized.length < original.length) await writeFile(filename, optimized);

  return { file: relativeName, before: original.length, after: finalBytes };
}

/**
 * Подготавливает копию public до того, как Vite раздаст файлы или присвоит им хеши.
 */
export function optimizePublicImages(projectRoot: string, app: "main" | "onlineconf"): Plugin {
  let stagedDir: string | undefined;

  async function cleanup() {
    if (!stagedDir) return;
    await rm(stagedDir, { recursive: true, force: true });
    stagedDir = undefined;
  }

  return {
    name: "optimize-public-images",
    apply: "build",
    async config() {
      const cacheDir = path.join(projectRoot, ".cache");
      await mkdir(cacheDir, { recursive: true });
      const tempDir = await mkdtemp(path.join(cacheDir, "public-images-"));
      stagedDir = tempDir;

      try {
        await cp(path.join(projectRoot, "public"), tempDir, { recursive: true });
        const files = await readdir(tempDir, { recursive: true, withFileTypes: true });
        const results = [];

        for (const file of files) {
          if (!file.isFile()) continue;
          const filename = path.join(file.parentPath, file.name);
          const result = await optimizeImage(
            filename,
            normalizePath(path.relative(tempDir, filename))
          );
          if (result) results.push(result);
        }

        if (app === "main") {
          console.table(results);
          return { publicDir: tempDir };
        }

        // OnlineConf импортирует файлы из public и использует общие SCSS-пути /assets/.
        return {
          resolve: {
            alias: [
              {
                find: /^(?:(?:\.\.\/)+public\/|\/)assets\//,
                replacement: `${normalizePath(tempDir)}/assets/`,
              },
            ],
          },
        };
      } catch (error) {
        await cleanup();
        throw error;
      }
    },
    closeBundle: cleanup,
  };
}
