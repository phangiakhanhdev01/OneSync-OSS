const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");

const root = path.resolve(__dirname, "..");
const assetDirectory = path.join(root, "assets", "brand");
const defaultOutputDirectory = path.join(root, "dist", ".staging", "brand-assets");

function createIco(pngImages) {
  const header = Buffer.alloc(6 + pngImages.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngImages.length, 4);

  let offset = header.length;
  pngImages.forEach(({ size, data }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });

  return Buffer.concat([header, ...pngImages.map(({ data }) => data)]);
}

async function renderIcon(source, size, overlay) {
  let image = sharp(source).resize(size, size, { fit: "contain" });
  if (overlay) {
    const scaledOverlay = await sharp(overlay).resize(size, size).png().toBuffer();
    image = image.composite([{ input: scaledOverlay, blend: "over" }]);
  }
  return image.png().toBuffer();
}

async function generateIcons(outputDirectory = defaultOutputDirectory) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const source = path.join(assetDirectory, "onesync.svg");
  const ring = path.join(assetDirectory, "onesync-tray-ring.svg");
  const icoImages = [];
  const runningIcoImages = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) {
    const data = await renderIcon(source, size);
    icoImages.push({ size, data });
    runningIcoImages.push({ size, data: await renderIcon(source, size, ring) });
    if (size === 256) {
      await fs.writeFile(path.join(outputDirectory, "onesync.png"), data);
    }
  }
  await fs.writeFile(path.join(outputDirectory, "onesync.ico"), createIco(icoImages));
  await fs.writeFile(path.join(outputDirectory, "onesync-running.ico"), createIco(runningIcoImages));
  const trayIcon = await renderIcon(source, 64);
  const runningTrayIcon = await renderIcon(source, 64, ring);
  const runningAppIcon = await renderIcon(source, 256, ring);
  await fs.writeFile(path.join(outputDirectory, "onesync-tray.png"), trayIcon);
  await fs.writeFile(path.join(outputDirectory, "onesync-tray-syncing.png"), runningTrayIcon);
  await fs.writeFile(path.join(outputDirectory, "onesync-running.png"), runningAppIcon);
}

if (require.main === module) {
  generateIcons(process.argv[2] ? path.resolve(process.argv[2]) : assetDirectory).catch((error) => {
    console.error("Unable to generate OneSync icons:", error);
    process.exitCode = 1;
  });
}

module.exports = { createIco, generateIcons };
