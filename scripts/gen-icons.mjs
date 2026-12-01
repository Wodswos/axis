#!/usr/bin/env node
/**
 * 统一生成 Axis (Option A: 异步闪烁短游标) 全平台 Logo 与图标资产。
 * 无外部依赖(纯 Node PNG/ICO 编码 + macOS iconutil 生成 .icns)。
 *
 * 覆盖目标:
 * 1. assets/brand/           — 母版 SVG (dark / light / mono) + Android 全套 mipmap/adaptive/monochrome 资产
 * 2. apps/web/public/        — favicon.svg, favicon.ico, safari-pinned-tab.svg, icons/{32,180,192,512,maskable-192,maskable-512,og-image}.png
 * 3. apps/desktop/src-tauri/ — icon.png, icon.icns, icon.ico, 32x32.png, 128x128.png, 128x128@2x.png, tray-template.png
 * 4. apps/mobile/            — iOS AppIcon-512@2x.png (1024 满幅不透明), Splash 启动图, www/ 与 ios/App/App/public/ 同步图标
 */
import { deflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = join(ROOT, 'assets', 'brand');
const ANDROID_DIR = join(BRAND_DIR, 'android');
const WEB_PUBLIC = join(ROOT, 'apps', 'web', 'public');
const WEB_ICONS = join(WEB_PUBLIC, 'icons');
const TAURI_ICONS = join(ROOT, 'apps', 'desktop', 'src-tauri', 'icons');
const IOS_APPICON = join(ROOT, 'apps', 'mobile', 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
const IOS_SPLASH = join(ROOT, 'apps', 'mobile', 'ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset');
const MOBILE_SYNC_DIRS = [
  join(ROOT, 'apps', 'mobile', 'www'),
  join(ROOT, 'apps', 'mobile', 'ios', 'App', 'App', 'public'),
];

for (const dir of [BRAND_DIR, ANDROID_DIR, WEB_ICONS, TAURI_ICONS]) {
  mkdirSync(dir, { recursive: true });
}

// ---------- 几何定义 (128x128 坐标系, Option A: 异步闪烁短游标) ----------
// 颜色角色: 'w' 主白, 's' 亮银, 'g' 中灰, 'd' 暗灰
const SHAPES = [
  { role: 'g', poly: [[71, 26], [82.44, 56.5], [68.44, 56.5], [64, 44.67]] },
  { role: 'g', poly: [[78.75, 84], [92.75, 84], [99.5, 102], [85.5, 102]] },
  { role: 'w', poly: [[57, 26], [71, 26], [42.5, 102], [28.5, 102]] },
  // 上轨 + 暗相位短游标
  { role: 'g', poly: [[62.56, 60.5], [77.2, 60.5], [78.6, 64.3], [61.14, 64.3]] },
  { role: 'd', poly: [[80.1, 62.3], [85.1, 62.3], [85.85, 64.3], [80.85, 64.3]] },
  // 中轨 + 高亮纯白短游标
  { role: 'w', poly: [[59.64, 68.3], [84.0, 68.3], [85.4, 72.1], [58.21, 72.1]] },
  { role: 'w', poly: [[87.2, 70.1], [92.7, 70.1], [93.45, 72.1], [87.95, 72.1]] },
  // 下轨 + 亮银短游标
  { role: 'g', poly: [[56.71, 76.1], [84.5, 76.1], [85.9, 79.9], [55.29, 79.9]] },
  { role: 's', poly: [[87.7, 77.9], [92.7, 77.9], [93.45, 79.9], [88.45, 79.9]] },
];

const PALETTE_DARK = {
  bg: [17, 17, 19, 255],      // #111113
  w: [250, 250, 250, 255],    // #fafafa
  s: [180, 180, 188, 255],    // #b4b4bc
  g: [122, 122, 130, 255],    // #7a7a82
  d: [82, 82, 91, 255],       // #52525b
};

const PALETTE_MONO_BLACK = {
  bg: null,
  w: [0, 0, 0, 255],
  s: [0, 0, 0, 180],
  g: [0, 0, 0, 115],
  d: [0, 0, 0, 90],
};

const PALETTE_MONO_WHITE = {
  bg: null,
  w: [255, 255, 255, 255],
  s: [255, 255, 255, 190],
  g: [255, 255, 255, 130],
  d: [255, 255, 255, 100],
};

// ---------- SVG 源码生成 ----------
function pathD(poly) {
  return `M ${poly.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;
}

function buildSvg({ mode }) {
  if (mode === 'dark') {
    const fills = { w: '#fafafa', s: '#b4b4bc', g: '#7a7a82', d: '#52525b' };
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="30" fill="#111113"/>
${SHAPES.map((s) => `  <path fill="${fills[s.role]}" d="${pathD(s.poly)}"/>`).join('\n')}
</svg>\n`;
  }
  if (mode === 'light') {
    const fills = { w: '#111113', s: '#52525b', g: '#8a8a94', d: '#a1a1aa' };
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="30" fill="#fafafa"/>
${SHAPES.map((s) => `  <path fill="${fills[s.role]}" d="${pathD(s.poly)}"/>`).join('\n')}
</svg>\n`;
  }
  if (mode === 'favicon') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <style>
    .bg { fill: #111113; }
    .w { fill: #fafafa; }
    .s { fill: #b4b4bc; }
    .g { fill: #7a7a82; }
    .d { fill: #52525b; }
    @media (prefers-color-scheme: light) {
      .bg { fill: #111113; }
    }
  </style>
  <rect class="bg" width="128" height="128" rx="30"/>
${SHAPES.map((s) => `  <path class="${s.role}" d="${pathD(s.poly)}"/>`).join('\n')}
</svg>\n`;
  }
  if (mode === 'safari-pinned') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
${SHAPES.map((s) => `  <path fill="#000000" d="${pathD(s.poly)}"/>`).join('\n')}
</svg>\n`;
  }
  // monochrome currentColor
  const opacities = { w: '1', s: '0.72', g: '0.45', d: '0.32' };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
${SHAPES.map((s) => `  <path fill="currentColor"${opacities[s.role] === '1' ? '' : ` fill-opacity="${opacities[s.role]}"`} d="${pathD(s.poly)}"/>`).join('\n')}
</svg>\n`;
}

// ---------- PNG / ICO 编码 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeICO(entries) {
  // entries: [{ size, png }]
  const count = entries.length;
  const header = Buffer.alloc(6 + count * 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(count, 4);
  let offset = header.length;
  entries.forEach(({ size, png }, idx) => {
    const base = 6 + idx * 16;
    header[base] = size >= 256 ? 0 : size;
    header[base + 1] = size >= 256 ? 0 : size;
    header[base + 2] = 0;
    header[base + 3] = 0;
    header.writeUInt16LE(1, base + 4);
    header.writeUInt16LE(32, base + 6);
    header.writeUInt32LE(png.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...entries.map((e) => e.png)]);
}

// ---------- 矢量光栅化 (4x4 超采样) ----------
function inPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function renderIcon({
  width,
  height = width,
  palette = PALETTE_DARK,
  shape = 'squircle', // 'squircle' | 'full' | 'circle' | 'none'
  inset = 0,          // 0..0.15 外边距比例 (如 macOS Dock ~0.095)
  glyphScale = 1,     // 相对于内容盒缩放比例 (如 maskable 0.80, adaptive 0.66)
  ss = 4,
}) {
  const buf = Buffer.alloc(width * height * 4);
  const minDim = Math.min(width, height);
  const boxSize = minDim * (1 - inset * 2);
  const boxX0 = (width - boxSize) / 2;
  const boxY0 = (height - boxSize) / 2;
  const radius = boxSize * (30 / 128);
  const cxCenter = width / 2;
  const cyCenter = height / 2;
  const glyphBox = boxSize * glyphScale;
  const gx0 = (width - glyphBox) / 2;
  const gy0 = (height - glyphBox) / 2;
  const n = ss * ss;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let pr = 0, pg = 0, pb = 0, pa = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;

          let inBg = false;
          if (shape === 'full') {
            inBg = true;
          } else if (shape === 'circle') {
            const dx = px - cxCenter;
            const dy = py - cyCenter;
            inBg = dx * dx + dy * dy <= (boxSize / 2) * (boxSize / 2);
          } else if (shape === 'squircle') {
            if (px >= boxX0 && px <= boxX0 + boxSize && py >= boxY0 && py <= boxY0 + boxSize) {
              const cx = Math.min(Math.max(px, boxX0 + radius), boxX0 + boxSize - radius);
              const cy = Math.min(Math.max(py, boxY0 + radius), boxY0 + boxSize - radius);
              const dx = px - cx;
              const dy = py - cy;
              inBg = dx * dx + dy * dy <= radius * radius;
            }
          }

          let col = inBg && palette.bg ? palette.bg : null;
          if (shape === 'none' || inBg) {
            const ux = ((px - gx0) / glyphBox) * 128;
            const uy = ((py - gy0) / glyphBox) * 128;
            if (ux >= 20 && ux <= 108 && uy >= 20 && uy <= 108) {
              for (let k = SHAPES.length - 1; k >= 0; k--) {
                if (inPoly(ux, uy, SHAPES[k].poly)) {
                  col = palette[SHAPES[k].role];
                  break;
                }
              }
            }
          }

          if (col) {
            const a = col[3] / 255;
            pr += col[0] * a;
            pg += col[1] * a;
            pb += col[2] * a;
            pa += a;
          }
        }
      }
      const idx = (y * width + x) * 4;
      const alpha = pa / n;
      if (alpha > 0) {
        buf[idx] = Math.round(pr / n / alpha);
        buf[idx + 1] = Math.round(pg / n / alpha);
        buf[idx + 2] = Math.round(pb / n / alpha);
        buf[idx + 3] = Math.round(alpha * 255);
      }
    }
  }
  return encodePNG(width, height, buf);
}

// ---------- 1. 母版 SVG ----------
writeFileSync(join(BRAND_DIR, 'axis-icon-dark.svg'), buildSvg({ mode: 'dark' }));
writeFileSync(join(BRAND_DIR, 'axis-icon-light.svg'), buildSvg({ mode: 'light' }));
writeFileSync(join(BRAND_DIR, 'axis-mark-mono.svg'), buildSvg({ mode: 'mono' }));
console.log('✓ assets/brand/ axis-icon-{dark,light}.svg, axis-mark-mono.svg');

// ---------- 2. Web & PWA ----------
const faviconSvg = buildSvg({ mode: 'favicon' });
const safariPinnedSvg = buildSvg({ mode: 'safari-pinned' });
writeFileSync(join(WEB_PUBLIC, 'favicon.svg'), faviconSvg);
writeFileSync(join(WEB_PUBLIC, 'safari-pinned-tab.svg'), safariPinnedSvg);

const ico16 = renderIcon({ width: 16, shape: 'squircle', ss: 4 });
const ico32 = renderIcon({ width: 32, shape: 'squircle', ss: 4 });
const ico48 = renderIcon({ width: 48, shape: 'squircle', ss: 4 });
writeFileSync(join(WEB_PUBLIC, 'favicon.ico'), encodeICO([
  { size: 16, png: ico16 },
  { size: 32, png: ico32 },
  { size: 48, png: ico48 },
]));

// Web PNG icons
writeFileSync(join(WEB_ICONS, 'icon-32.png'), ico32);
// Apple Touch Icon: 满幅不透明深色底, iOS 自动裁圆角
writeFileSync(join(WEB_ICONS, 'icon-180.png'), renderIcon({ width: 180, shape: 'full', glyphScale: 0.96, ss: 4 }));
writeFileSync(join(WEB_ICONS, 'icon-192.png'), renderIcon({ width: 192, shape: 'squircle', ss: 4 }));
writeFileSync(join(WEB_ICONS, 'icon-512.png'), renderIcon({ width: 512, shape: 'squircle', ss: 3 }));
// PWA Maskable (Android / Chrome 自适应安全区 80%)
writeFileSync(join(WEB_ICONS, 'icon-maskable-192.png'), renderIcon({ width: 192, shape: 'full', glyphScale: 0.78, ss: 4 }));
writeFileSync(join(WEB_ICONS, 'icon-maskable-512.png'), renderIcon({ width: 512, shape: 'full', glyphScale: 0.78, ss: 3 }));
// Open Graph 社交分享预览图 (1200x630)
writeFileSync(join(WEB_ICONS, 'og-image.png'), renderIcon({ width: 1200, height: 630, shape: 'full', glyphScale: 0.56, ss: 2 }));
console.log('✓ apps/web/public/ favicon.{svg,ico}, safari-pinned-tab.svg & icons/*');

// ---------- 3. Desktop Tauri (macOS / Windows / Linux / Menu Bar Tray) ----------
// macOS Big Sur+ 规范: 1024 画布内约 824x824 圆角矩形 (~9.5% inset)
writeFileSync(join(TAURI_ICONS, '32x32.png'), renderIcon({ width: 32, shape: 'squircle', inset: 0.08, ss: 4 }));
writeFileSync(join(TAURI_ICONS, '128x128.png'), renderIcon({ width: 128, shape: 'squircle', inset: 0.09, ss: 4 }));
writeFileSync(join(TAURI_ICONS, '128x128@2x.png'), renderIcon({ width: 256, shape: 'squircle', inset: 0.095, ss: 3 }));
writeFileSync(join(TAURI_ICONS, 'icon.png'), renderIcon({ width: 512, shape: 'squircle', inset: 0.095, ss: 3 }));

// Windows .ico (16/24/32/48/64/128/256)
writeFileSync(join(TAURI_ICONS, 'icon.ico'), encodeICO([
  { size: 16, png: renderIcon({ width: 16, shape: 'squircle', inset: 0.04, ss: 4 }) },
  { size: 24, png: renderIcon({ width: 24, shape: 'squircle', inset: 0.04, ss: 4 }) },
  { size: 32, png: renderIcon({ width: 32, shape: 'squircle', inset: 0.04, ss: 4 }) },
  { size: 48, png: renderIcon({ width: 48, shape: 'squircle', inset: 0.05, ss: 4 }) },
  { size: 64, png: renderIcon({ width: 64, shape: 'squircle', inset: 0.06, ss: 4 }) },
  { size: 128, png: renderIcon({ width: 128, shape: 'squircle', inset: 0.06, ss: 3 }) },
  { size: 256, png: renderIcon({ width: 256, shape: 'squircle', inset: 0.06, ss: 3 }) },
]));

// macOS 菜单栏 Template Image (44x44 @2x 纯黑透明底, macOS 自动反色适配明暗菜单栏)
writeFileSync(join(TAURI_ICONS, 'tray-template.png'), renderIcon({
  width: 44,
  palette: PALETTE_MONO_BLACK,
  shape: 'none',
  glyphScale: 1.05,
  ss: 4,
}));

// macOS .icns 纯 Node 编码 (兼容 macOS & Linux CI, 含 16..1024 全分辨率 PNG 块)
function encodeICNS(entries) {
  const chunks = entries.map(({ type, png }) => {
    const hdr = Buffer.alloc(8);
    hdr.write(type, 0, 4, 'ascii');
    hdr.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([hdr, png]);
  });
  const totalLen = 8 + chunks.reduce((acc, c) => acc + c.length, 0);
  const fileHdr = Buffer.alloc(8);
  fileHdr.write('icns', 0, 4, 'ascii');
  fileHdr.writeUInt32BE(totalLen, 4);
  return Buffer.concat([fileHdr, ...chunks]);
}

const icnsPng = {
  16: renderIcon({ width: 16, shape: 'squircle', inset: 0.08, ss: 4 }),
  32: renderIcon({ width: 32, shape: 'squircle', inset: 0.08, ss: 4 }),
  64: renderIcon({ width: 64, shape: 'squircle', inset: 0.09, ss: 4 }),
  128: renderIcon({ width: 128, shape: 'squircle', inset: 0.095, ss: 3 }),
  256: renderIcon({ width: 256, shape: 'squircle', inset: 0.095, ss: 3 }),
  512: renderIcon({ width: 512, shape: 'squircle', inset: 0.095, ss: 2 }),
  1024: renderIcon({ width: 1024, shape: 'squircle', inset: 0.095, ss: 2 }),
};
writeFileSync(
  join(TAURI_ICONS, 'icon.icns'),
  encodeICNS([
    { type: 'icp4', png: icnsPng[16] },
    { type: 'ic11', png: icnsPng[32] },
    { type: 'icp5', png: icnsPng[32] },
    { type: 'ic12', png: icnsPng[64] },
    { type: 'icp6', png: icnsPng[64] },
    { type: 'ic07', png: icnsPng[128] },
    { type: 'ic13', png: icnsPng[256] },
    { type: 'ic08', png: icnsPng[256] },
    { type: 'ic14', png: icnsPng[512] },
    { type: 'ic09', png: icnsPng[512] },
    { type: 'ic10', png: icnsPng[1024] },
  ]),
);
console.log('✓ apps/desktop/src-tauri/icons/ icon.{icns,ico,png}, tray-template.png');

// ---------- 4. Mobile iOS (Capacitor AppIcon + Splash + www 同步) ----------
if (existsSync(IOS_APPICON)) {
  // iOS App Icon 必须为 1024x1024 不透明满幅图 (Apple HIG 禁止透明圆角)
  writeFileSync(join(IOS_APPICON, 'AppIcon-512@2x.png'), renderIcon({
    width: 1024,
    shape: 'full',
    glyphScale: 0.96,
    ss: 2,
  }));
  console.log('✓ apps/mobile/ios AppIcon-512@2x.png (1024x1024 opaque)');
}

if (existsSync(IOS_SPLASH)) {
  // 极简深空启动图 (统一 1x/2x/3x)
  const splashPng = renderIcon({
    width: 1366,
    height: 1366,
    shape: 'full',
    glyphScale: 0.22,
    ss: 2,
  });
  for (const fname of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
    writeFileSync(join(IOS_SPLASH, fname), splashPng);
  }
  console.log('✓ apps/mobile/ios Splash.imageset');
}

for (const syncRoot of MOBILE_SYNC_DIRS) {
  if (!existsSync(syncRoot)) continue;
  const syncIcons = join(syncRoot, 'icons');
  mkdirSync(syncIcons, { recursive: true });
  for (const f of ['favicon.svg', 'favicon.ico', 'safari-pinned-tab.svg']) {
    copyFileSync(join(WEB_PUBLIC, f), join(syncRoot, f));
  }
  for (const f of ['icon-32.png', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png']) {
    copyFileSync(join(WEB_ICONS, f), join(syncIcons, f));
  }
  console.log(`✓ synced mobile web icons → ${syncRoot.replace(ROOT + '/', '')}`);
}

// ---------- 5. Android 全套就绪资产 (Adaptive + Legacy + Monochrome + Play Store) ----------
const ANDROID_DENSITIES = [
  ['mipmap-mdpi', 48, 108],
  ['mipmap-hdpi', 72, 162],
  ['mipmap-xhdpi', 96, 216],
  ['mipmap-xxhdpi', 144, 324],
  ['mipmap-xxxhdpi', 192, 432],
];
for (const [folder, legacySize, adaptiveSize] of ANDROID_DENSITIES) {
  const dir = join(ANDROID_DIR, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ic_launcher.png'), renderIcon({ width: legacySize, shape: 'squircle', inset: 0.04, ss: 4 }));
  writeFileSync(join(dir, 'ic_launcher_round.png'), renderIcon({ width: legacySize, shape: 'circle', inset: 0.02, ss: 4 }));
  // Adaptive foreground: 108dp 中央 66dp 安全区 (scale ~0.62)
  writeFileSync(join(dir, 'ic_launcher_foreground.png'), renderIcon({
    width: adaptiveSize,
    palette: { ...PALETTE_DARK, bg: null },
    shape: 'none',
    glyphScale: 0.62,
    ss: 3,
  }));
  // Android 13+ Material You Monochrome Themed Icon
  writeFileSync(join(dir, 'ic_launcher_monochrome.png'), renderIcon({
    width: adaptiveSize,
    palette: PALETTE_MONO_WHITE,
    shape: 'none',
    glyphScale: 0.62,
    ss: 3,
  }));
}
writeFileSync(join(ANDROID_DIR, 'play-store-512.png'), renderIcon({ width: 512, shape: 'full', glyphScale: 0.92, ss: 3 }));
writeFileSync(
  join(ANDROID_DIR, 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <color name="ic_launcher_background">#111113</color>\n</resources>\n`,
);
console.log('✓ assets/brand/android/ mipmap-{mdpi..xxxhdpi} + play-store-512.png');
