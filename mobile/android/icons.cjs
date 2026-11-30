// Generates the Android launcher icons and splash image from the web brand assets.
//   node mobile/android/icons.cjs      (after `pnpm install` in apps/web)
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "../..");
const pnpm = path.join(root, "apps/web/node_modules/.pnpm");
const dir = fs.readdirSync(pnpm).filter((d) => d.startsWith("sharp@")).sort().pop();
const sharp = require(path.join(pnpm, dir, "node_modules/sharp"));
const brand = path.join(root, "apps/web/public/brand");
const res = path.join(__dirname, "app/src/main/res");

async function centered(src, canvas, logo, background, out) {
  const img = await sharp(src).resize({ width: logo, height: logo, fit: "inside" }).toBuffer();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp({ create: { width: canvas, height: canvas, channels: 4, background } }).composite([{ input: img, gravity: "center" }]).png().toFile(out);
}

(async () => {
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };
  const white = { r: 255, g: 255, b: 255, alpha: 1 };
  for (const [dpi, k] of [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]]) {
    // Adaptive icon: 108dp canvas, of which only the centre 66dp is always visible.
    await centered(`${brand}/logo-mark.png`, 108 * k, Math.round(58 * k), clear, path.join(res, `mipmap-${dpi}/ic_launcher_foreground.png`));
    await centered(`${brand}/logo-mark.png`, 48 * k, Math.round(40 * k), white, path.join(res, `mipmap-${dpi}/ic_launcher.png`));
  }
  await centered(`${brand}/logo-full.png`, 900, 720, clear, path.join(res, "drawable-xxhdpi/splash.png"));
  console.log("icons + splash written");
})();
