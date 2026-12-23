/**
 * 生成封面风格样片（用于 WebUI 风格选择器）
 *
 * 不依赖外部测试素材：内置生成一组合成海报（渐变 + 文字 + 几何装饰），
 * 再调用 covergen 逐风格渲染 1920×1080，最后缩放为 640×360 落到
 * frontend/images/styles/<style>.png。
 *
 * 用法：node scripts/gen-style-samples.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createRequire } = require("module");

const BASE = path.join(__dirname, "..");
// sharp 装在 backend/node_modules，脚本从仓库根运行也能解析
const backendRequire = createRequire(path.join(BASE, "backend", "package.json"));
const sharp = backendRequire("sharp");
const covergen = require("../backend/lib/covergen");

const OUT_DIR = path.join(BASE, "frontend", "images", "styles");

const STYLES = [
  { id: "cards", zh: "电影", en: "MOVIE" },
  { id: "backdrop", zh: "电影", en: "MOVIE" },
  { id: "grid", zh: "电影", en: "MOVIE" },
  { id: "center", zh: "电影", en: "MOVIE" },
  { id: "split", zh: "电影", en: "MOVIE" },
  { id: "film", zh: "电影", en: "MOVIE" },
];

// 合成海报用的虚构片名与配色（不引用真实作品）
const FAKE = [
  ["星海之外", "#1f3b73", "#4a8bd6"],
  ["长夜将尽", "#5a1f2b", "#c25a4a"],
  ["雾港", "#1d4038", "#5aa88c"],
  ["第七个夏天", "#6b4a12", "#d9a441"],
  ["静默山谷", "#2b2140", "#8a6bc4"],
  ["回声", "#0f3f4a", "#3fa6b8"],
  ["逆光旅人", "#5c2b12", "#e08246"],
  ["白昼边缘", "#3a3f4a", "#9aa6b8"],
  ["南方来信", "#20402a", "#62a35c"],
  ["浮城", "#4a1f45", "#b95aa8"],
];

function fontFace() {
  const dir = covergen.resolveFontDir();
  const f = ["chaohei.ttf", "yasong.ttf"].map((n) => path.join(dir, n)).find((p) => fs.existsSync(p));
  return f ? `@font-face{font-family:'F';src:url('file://${f.replace(/\\/g, "/")}')}` : "";
}

async function makePoster(title, c1, c2, i) {
  const w = 600, h = 900;
  const rot = -18 + (i % 5) * 9;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <style>${fontFace()}</style>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>
    </linearGradient>
    <radialGradient id="r" cx="${0.3 + (i % 3) * 0.2}" cy="0.3" r="0.62">
      <stop offset="0" stop-color="rgba(255,255,255,0.42)"/>
      <stop offset="1" stop-color="rgba(255,255,255,0)"/>
    </radialGradient>
    <linearGradient id="v" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.45" stop-color="rgba(0,0,0,0)"/>
      <stop offset="1" stop-color="rgba(0,0,0,0.55)"/>
    </linearGradient>
    <linearGradient id="s" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="rgba(255,255,255,0)"/>
      <stop offset="0.5" stop-color="rgba(255,255,255,0.16)"/>
      <stop offset="1" stop-color="rgba(255,255,255,0)"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <rect width="${w}" height="${h}" fill="url(#r)"/>
  <g opacity="0.9">
    <rect x="${-140 + (i % 3) * 60}" y="${180 + (i % 4) * 40}" width="${520}" height="${90}" fill="url(#s)" transform="rotate(${rot} 300 450)"/>
    <circle cx="${430 - (i % 4) * 70}" cy="${300 + (i % 3) * 40}" r="${120 + (i % 5) * 26}" fill="none" stroke="rgba(255,255,255,0.20)" stroke-width="10"/>
    <rect x="${60 + (i % 4) * 90}" y="${120 + (i % 3) * 50}" width="${26 + (i % 4) * 10}" height="${420}" fill="rgba(255,255,255,0.10)" transform="rotate(${-rot * 0.6} 300 400)"/>
  </g>
  <rect width="${w}" height="${h}" fill="url(#v)"/>
  <text x="${w / 2}" y="${Math.round(h * 0.54)}" font-family="F" font-size="70" fill="rgba(255,255,255,0.94)" font-weight="bold" text-anchor="middle" letter-spacing="4">${title}</text>
  <text x="${w / 2}" y="${Math.round(h * 0.54) + 46}" font-family="F" font-size="20" fill="rgba(255,255,255,0.62)" text-anchor="middle" letter-spacing="10">FILM</text>
  <text x="${w / 2}" y="${h - 60}" font-family="F" font-size="22" fill="rgba(255,255,255,0.55)" text-anchor="middle" letter-spacing="6">SAMPLE ${String(i + 1).padStart(2, "0")}</text>
</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cover-sample-"));
  const items = [];
  for (let i = 0; i < FAKE.length; i++) {
    const [t, c1, c2] = FAKE[i];
    const p = path.join(tmp, `p${i}.jpg`);
    fs.writeFileSync(p, await makePoster(t, c1, c2, i));
    items.push({ title: t, posterPath: p });
  }
  console.log(`合成海报 ${items.length} 张 → ${tmp}`);

  const lib = { name: "电影", items };
  for (const s of STYLES) {
    const buf = await covergen.generateLibraryBanner(lib, { style: s.id, zhName: s.zh, enName: s.en });
    const meta = await sharp(buf).metadata();
    const thumb = await sharp(buf).resize(640, 360, { fit: "cover" }).png({ compressionLevel: 9 }).toBuffer();
    fs.writeFileSync(path.join(OUT_DIR, `${s.id}.png`), thumb);
    console.log(`✅ ${s.id}.png  ${meta.width}x${meta.height} → 640x360 (${(thumb.length / 1024).toFixed(0)}KB)`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("样片完成:", OUT_DIR);
})().catch((e) => { console.error("FAIL:", e); process.exit(1); });
