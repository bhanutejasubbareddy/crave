import { readdir, mkdir, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sharp from "sharp";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDirectory = path.join(projectRoot, "assets", "flash-vegetables");
const outputDirectory = path.join(sourceDirectory, "optimized");
const maxWidth = 600;
const maxWebpBytes = 50 * 1024;
const webpWidths = [600, 540, 480, 420, 360, 300];

function formatBytes(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function createWebp(sourcePath) {
  for (const width of webpWidths) {
    let low = 30;
    let high = 78;
    let bestOutput;

    while (low <= high) {
      const quality = Math.floor((low + high) / 2);
      const output = await sharp(sourcePath)
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality, effort: 6 })
        .toBuffer();

      if (output.length < maxWebpBytes) {
        bestOutput = output;
        low = quality + 1;
      } else {
        high = quality - 1;
      }
    }

    if (bestOutput) return bestOutput;
  }

  throw new Error(`Could not compress ${path.basename(sourcePath)} below ${formatBytes(maxWebpBytes)}.`);
}

await mkdir(outputDirectory, { recursive: true });

const imageFiles = (await readdir(sourceDirectory))
  .filter((name) => /\.jpe?g$/i.test(name))
  .sort();
let sourceBytes = 0;
let jpegBytes = 0;
let webpBytes = 0;
let avifBytes = 0;
let largestWebpBytes = 0;

for (const filename of imageFiles) {
  const sourcePath = path.join(sourceDirectory, filename);
  const sourceSize = (await stat(sourcePath)).size;
  const outputName = filename.replace(/\.jpe?g$/i, "");
  const image = sharp(sourcePath).rotate().resize({ width: maxWidth, withoutEnlargement: true });
  const [jpegResult, avifResult, webpOutput] = await Promise.all([
    image.clone().jpeg({ quality: 82, mozjpeg: true }).toFile(path.join(outputDirectory, `${outputName}.jpg`)),
    image.clone().avif({ quality: 52, effort: 4 }).toFile(path.join(outputDirectory, `${outputName}.avif`)),
    createWebp(sourcePath),
  ]);
  await writeFile(path.join(outputDirectory, `${outputName}.webp`), webpOutput);

  sourceBytes += sourceSize;
  jpegBytes += jpegResult.size;
  webpBytes += webpOutput.length;
  avifBytes += avifResult.size;
  largestWebpBytes = Math.max(largestWebpBytes, webpOutput.length);
}

console.log(`Optimized ${imageFiles.length} product photos to max ${maxWidth}px from ${formatBytes(sourceBytes)}: JPEG fallback ${formatBytes(jpegBytes)}, WebP ${formatBytes(webpBytes)} (largest ${formatBytes(largestWebpBytes)}; limit ${formatBytes(maxWebpBytes)}), AVIF ${formatBytes(avifBytes)}.`);
