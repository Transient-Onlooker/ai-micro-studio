// 以 Studio 主标识生成所有平台资源。小图标单独对齐像素，避免系统缩小时键帽连成一片。
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const icons = join(root, "src-tauri/icons");
const tmp = mkdtempSync(join(tmpdir(), "ai-micro-studio-icons-"));
function render(source, output, sizes = []) {
  const cli = join(root, "node_modules/@tauri-apps/cli/tauri.js");
  execFileSync(process.execPath, [cli, "icon", source, "-o", output,
    ...sizes.flatMap(size => ["--png", String(size)])], { cwd: root, stdio: "inherit" });
}

// ICO 目录中的每一帧直接嵌入等尺寸的透明 PNG，覆盖 Windows 常用缩放比例。
function windowsIcon(sizes) {
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const frames = sizes.map((size, i) => {
    const png = readFileSync(join(tmp, `${size}x${size}.png`));
    const entry = 6 + 16 * i;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
    return png;
  });
  return Buffer.concat([header, ...frames]);
}

try {
  const small = [16, 20, 24, 28, 32];
  const large = [40, 48, 64, 96, 128, 256];
  render("public/assets/ai-micro.svg", icons);
  render("public/assets/ai-micro.svg", tmp, large);
  render("src-tauri/studio-small.svg", tmp, small);
  writeFileSync(join(icons, "icon.ico"), windowsIcon([...small, ...large]));
  copyFileSync(join(tmp, "32x32.png"), join(icons, "32x32.png"));
  copyFileSync(join(icons, "icon.png"), join(root, "public/assets/ai-micro.png"));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
