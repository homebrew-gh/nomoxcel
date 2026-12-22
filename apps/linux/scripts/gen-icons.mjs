#!/usr/bin/env node
/**
 * Generate platform icon sizes from assets/icon-source.png.
 * Requires: npm install (in this directory) — see package.json.
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Jimp } from "jimp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(__dirname, "..", "assets");
const SOURCE = join(ASSETS, "icon-source.png");
const REPO = join(__dirname, "..", "..", "..");

const LINUX_SIZES = [32, 48, 128, 256];
const WEB_SIZES = [
  { size: 16, name: "favicon-16x16.png" },
  { size: 32, name: "favicon-32x32.png" },
  { size: 180, name: "apple-touch-icon.png" },
  { size: 512, name: "icon-512.png" },
];
const ANDROID_DENSITIES = [
  { folder: "drawable-mdpi", size: 108 },
  { folder: "drawable-hdpi", size: 162 },
  { folder: "drawable-xhdpi", size: 216 },
  { folder: "drawable-xxhdpi", size: 324 },
  { folder: "drawable-xxxhdpi", size: 432 },
];

async function resize(source, size) {
  return source.clone().resize({ w: size, h: size });
}

async function writePng(img, path) {
  mkdirSync(dirname(path), { recursive: true });
  await img.write(path);
  console.log(`  ${path}`);
}

async function main() {
  if (!existsSync(SOURCE)) {
    console.error(`Missing ${SOURCE}`);
    console.error("Place a square 1024×1024 master icon there, then re-run.");
    process.exit(1);
  }

  const source = await Jimp.read(SOURCE);
  console.log(`Source: ${SOURCE} (${source.bitmap.width}×${source.bitmap.height})`);

  console.log("\nLinux .deb icons:");
  for (const size of LINUX_SIZES) {
    await writePng(await resize(source, size), join(ASSETS, `icon-${size}.png`));
  }

  const webPublic = join(REPO, "apps", "web", "web", "public");
  console.log("\nWeb favicons:");
  for (const { size, name } of WEB_SIZES) {
    await writePng(await resize(source, size), join(webPublic, name));
  }

  const androidRes = join(REPO, "apps", "android", "app", "src", "main", "res");
  console.log("\nAndroid adaptive foreground:");
  for (const { folder, size } of ANDROID_DENSITIES) {
    await writePng(
      await resize(source, size),
      join(androidRes, folder, "ic_launcher_foreground.png"),
    );
  }

  const start9Icon = join(REPO, "packages", "start9", "icon.png");
  console.log("\nStart9 icon:");
  await writePng(await resize(source, 512), start9Icon);

  console.log("\nDone.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
