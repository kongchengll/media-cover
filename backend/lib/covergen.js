/**
 * 封面生成引擎（v7：六种风格）
 *
 * 风格（16:9 / 1920×1080，供飞牛影视媒体库卡片使用）：
 *  1) cards     海报叠放 —— 鲜艳渐变底 + 左侧大标题 + 右侧扇形叠放海报卡片（参考图1）
 *  2) backdrop  全屏海报 —— 影片海报铺满全屏 + 左侧暗色渐变 + 左侧标题（参考图2）
 *  3) grid      海报墙   —— 柔和底色 + 左侧标题 + 右侧斜向海报网格墙（参考图3）
 *  4) center    居中标题 —— 鲜艳渐变纯色底 + 居中大标题与英文副标题（参考图4）
 *  5) split     左右分栏 —— 左侧主题纯色标题区 + 右侧海报满幅（v7 新增）
 *  6) film      胶片长条 —— 暗色底 + 倾斜胶片带内嵌海报 + 左上标题（v7 新增）
 *
 * 依赖 sharp（跨平台二进制由 npm install --os=linux 打包）。
 */
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

let gifenc = null;
try { gifenc = require("gifenc"); } catch (e) { gifenc = null; }

const FONT_ZH = "CoverZH";
const FONT_EN = "CoverEN";

const FORMATS = ["png", "jpg", "gif"];
function normalizeFormat(f) {
  const s = String(f || "png").toLowerCase();
  if (s === "jpeg") return "jpg";
  if (s === "webp") return "webp";
  if (s === "gif") return "gif";
  return FORMATS.includes(s) ? s : "png";
}

const STYLES = ["cards", "backdrop", "grid", "center", "split", "film"];
/** 旧风格 id → 新风格（v5 及更早配置平滑迁移） */
const STYLE_ALIAS = {
  collage: "cards", "poster-wall": "cards", tilted: "cards", filmstrip: "cards",
  poster: "cards", featured: "cards", spotlight: "cards", cinematic: "cards",
  wide: "backdrop", minimal: "backdrop", gradient: "backdrop",
  fullscreen: "backdrop", glass: "backdrop",
};
function normalizeStyle(s) {
  const v = String(s || "").toLowerCase();
  if (STYLES.includes(v)) return v;
  if (STYLE_ALIAS[v]) return STYLE_ALIAS[v];
  return "cards";
}

let fontCache = { zh: null, en: null };
function resolveFontDir() {
  if (process.env.TRIM_APPDEST) {
    const p = path.join(process.env.TRIM_APPDEST, "server", "fonts");
    if (fs.existsSync(p)) return p;
  }
  return path.join(__dirname, "..", "fonts");
}
function loadFont(name) {
  const dir = resolveFontDir();
  for (const c of [path.join(dir, name), path.join(dir, name.replace(/\.ttf$/, ".otf"))]) if (fs.existsSync(c)) return c;
  try { const f = fs.readdirSync(dir).find((x) => /\.(ttf|otf)$/i.test(x)); if (f) return path.join(dir, f); } catch (e) {}
  return null;
}
function getFontFace() {
  if (!fontCache.zh) fontCache.zh = loadFont("chaohei.ttf");
  if (!fontCache.en) fontCache.en = loadFont("chaohei.ttf");
  const faces = [];
  if (fontCache.zh) faces.push(`@font-face{font-family:'${FONT_ZH}';src:url('file://${fontCache.zh.replace(/\\/g, "/")}')}`);
  if (fontCache.en) faces.push(`@font-face{font-family:'${FONT_EN}';src:url('file://${fontCache.en.replace(/\\/g, "/")}')}`);
  return faces.join("");
}
function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
async function posterToDataUri(src, w, h) {
  try {
    const buf = await sharp(src).resize(w, h, { fit: "cover", position: "centre" }).jpeg({ quality: 84 }).toBuffer();
    return `data:image/jpeg;base64,${buf.toString("base64")}`;
  } catch (e) { return null; }
}
async function extractThemeColor(src) {
  try {
    const { data, info } = await sharp(src).resize(40, 60, { fit: "cover" }).raw().toBuffer({ resolveWithObject: true });
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += info.channels) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
    r = Math.round((r / n) * 0.82); g = Math.round((g / n) * 0.82); b = Math.round((b / n) * 0.82);
    return { r: Math.min(255, r + 26), g: Math.min(255, g + 26), b: Math.min(255, b + 26) };
  } catch (e) { return { r: 34, g: 40, b: 58 }; }
}
const W = 1920, H = 1080;
function hex(c) { const h = (x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0"); return `#${h(c.r)}${h(c.g)}${h(c.b)}`; }
function shift(c, d) { return { r: Math.max(0, Math.min(255, c.r + d)), g: Math.max(0, Math.min(255, c.g + d)), b: Math.max(0, Math.min(255, c.b + d)) }; }

/** 取主色的「鲜艳纯色」（保留色相，拉高饱和度、压低明度）——对齐参考图的纯色底 */
function vivid(c, s = 0.62, l = 0.44) {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  const C = (1 - Math.abs(2 * l - 1)) * s;
  const X = C * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - C / 2;
  let r1, g1, b1;
  if (h < 60) { r1 = C; g1 = X; b1 = 0; }
  else if (h < 120) { r1 = X; g1 = C; b1 = 0; }
  else if (h < 180) { r1 = 0; g1 = C; b1 = X; }
  else if (h < 240) { r1 = 0; g1 = X; b1 = C; }
  else if (h < 300) { r1 = X; g1 = 0; b1 = C; }
  else { r1 = C; g1 = 0; b1 = X; }
  return { r: Math.round((r1 + m) * 255), g: Math.round((g1 + m) * 255), b: Math.round((b1 + m) * 255) };
}

/** 主题色向白色稀释（grid 风格的柔和浅底） */
function pastel(c, amount = 0.55) {
  return {
    r: Math.round(c.r + (255 - c.r) * amount),
    g: Math.round(c.g + (255 - c.g) * amount),
    b: Math.round(c.b + (255 - c.b) * amount),
  };
}

/** 生成媒体库封面（1920×1080） */
async function generateLibraryBanner(lib, opts = {}) {
  const style = normalizeStyle(opts.style);
  const zhName = opts.zhName || lib.name;
  const enName = opts.enName || "";
  const itemsWithPoster = lib.items.filter((i) => i.posterPath);
  const themeSrc = itemsWithPoster[0] ? itemsWithPoster[0].posterPath : null;
  const theme = themeSrc ? await extractThemeColor(themeSrc) : { r: 34, g: 40, b: 58 };

  const spec = {
    cards: { count: 3, w: 620, h: 880 },
    backdrop: { count: 1, w: 1920, h: 1080 },
    grid: { count: 12, w: 380, h: 560 },
    center: { count: 0, w: 0, h: 0 },
    split: { count: 1, w: 1200, h: 1080 },
    film: { count: 3, w: 420, h: 620 },
  }[style];

  const uris = [];
  for (const it of itemsWithPoster.slice(0, spec.count)) {
    const u = await posterToDataUri(it.posterPath, spec.w, spec.h);
    if (u) uris.push(u);
  }

  const fontFace = getFontFace();
  let svg;
  if (style === "backdrop") svg = buildBackdropSvg(uris[0], theme, zhName, enName, fontFace);
  else if (style === "grid") svg = buildGridSvg(uris, theme, zhName, enName, fontFace);
  else if (style === "center") svg = buildCenterSvg(theme, zhName, enName, fontFace);
  else if (style === "split") svg = buildSplitSvg(uris[0], theme, zhName, enName, fontFace);
  else if (style === "film") svg = buildFilmSvg(uris, theme, zhName, enName, fontFace);
  else svg = buildCardsSvg(uris, theme, zhName, enName, fontFace);

  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** 左侧标题组（大标题 + 英文 + 短线） */
function titleBlock(zhName, enName, x, cy, color, subColor, size, shadow) {
  const s = size || 138;
  const filter = shadow ? ` filter="url(#tsh)"` : "";
  let out = `<text x="${x}" y="${cy}" font-family="'${FONT_ZH}'" font-size="${s}" fill="${color}" font-weight="bold"${filter}>${esc(zhName)}</text>`;
  if (enName) out += `<text x="${x + 6}" y="${cy + s * 0.62}" font-family="'${FONT_EN}'" font-size="${Math.round(s * 0.34)}" fill="${subColor}" letter-spacing="8"${filter}>${esc(enName)}</text>`;
  out += `<rect x="${x + 6}" y="${cy + s * 0.86}" width="${Math.round(s * 1.1)}" height="9" rx="4.5" fill="${subColor}"/>`;
  return out;
}

/** 风格1 cards 海报叠放 —— 鲜艳渐变底 + 左大标题 + 右侧扇形叠放海报卡片（参考图1） */
function buildCardsSvg(uris, theme, zhName, enName, fontFace) {
  const base = vivid(theme);
  const d1 = hex(base);
  const d2 = hex(shift(base, 46));
  const cx = 1430, cy = H / 2;
  // 三张卡片扇形叠放：后 → 前
  const cards = [
    { rot: -14, dx: -210, dy: 30, uri: uris[2] || uris[0] || null },
    { rot: -3, dx: -40, dy: -6, uri: uris[1] || uris[0] || null },
    { rot: 10, dx: 140, dy: 26, uri: uris[0] || null },
  ];
  const pw = 540, ph = 780, rx = 34;
  let cardEls = "";
  cards.forEach((c, i) => {
    if (!c.uri) return;
    cardEls += `
    <g transform="translate(${c.dx} ${c.dy}) rotate(${c.rot})">
      <rect x="${-pw / 2}" y="${-ph / 2}" width="${pw}" height="${ph}" rx="${rx}" fill="#ffffff" filter="url(#csh)"/>
      <image x="${-pw / 2}" y="${-ph / 2}" width="${pw}" height="${ph}" preserveAspectRatio="xMidYMid slice" href="${c.uri}" clip-path="url(#cc${i})"/>
      <clipPath id="cc${i}"><rect x="${-pw / 2}" y="${-ph / 2}" width="${pw}" height="${ph}" rx="${rx}"/></clipPath>
    </g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><style>${fontFace}</style>
    <linearGradient id="cbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${d2}"/>
      <stop offset="1" stop-color="${d1}"/>
    </linearGradient>
    <radialGradient id="cglow" cx="0.74" cy="0.46" r="0.6">
      <stop offset="0" stop-color="rgba(255,255,255,0.18)"/>
      <stop offset="1" stop-color="rgba(255,255,255,0)"/>
    </radialGradient>
    <filter id="csh" x="-30%" y="-30%" width="160%" height="170%">
      <feDropShadow dx="0" dy="26" stdDeviation="36" flood-color="rgba(0,0,0,0.42)"/>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#cbg)"/>
  <rect width="${W}" height="${H}" fill="url(#cglow)"/>
  <g transform="translate(${cx} ${cy})">${cardEls}</g>
  ${titleBlock(zhName, enName, 112, H / 2 - 22, "#ffffff", "rgba(255,255,255,0.92)", 158)}
</svg>`;
}

/** 风格2 backdrop 全屏海报 —— 影片海报铺满 + 左侧暗色渐变 + 左侧标题（参考图2） */
function buildBackdropSvg(uri, theme, zhName, enName, fontFace) {
  const d1 = hex(theme);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><style>${fontFace}</style>
    <linearGradient id="bscrim" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="rgba(0,0,0,0.62)"/>
      <stop offset="0.42" stop-color="rgba(0,0,0,0.34)"/>
      <stop offset="0.68" stop-color="rgba(0,0,0,0)"/>
    </linearGradient>
    <linearGradient id="bvig" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.72" stop-color="rgba(0,0,0,0)"/>
      <stop offset="1" stop-color="rgba(0,0,0,0.3)"/>
    </linearGradient>
  </defs>
  ${uri ? `<image x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice" href="${uri}"/>` : `<rect width="${W}" height="${H}" fill="${d1}"/>`}
  <rect width="${W}" height="${H}" fill="url(#bscrim)"/>
  <rect width="${W}" height="${H}" fill="url(#bvig)"/>
  ${titleBlock(zhName, enName, 112, H / 2 - 14, "#ffffff", "rgba(255,255,255,0.94)", 150)}
</svg>`;
}

/** 风格3 grid 海报墙 —— 柔和底色 + 左标题 + 右侧斜向海报网格墙（参考图3） */
function buildGridSvg(uris, theme, zhName, enName, fontFace) {
  const base = vivid(theme, 0.5, 0.56);
  const baseHex = hex(pastel(base, 0.18));
  const cols = 3, rows = 4, pw = 320, ph = 470, gap = 18, rx = 18;
  const gridW = cols * pw + (cols - 1) * gap;
  const gridH = rows * ph + (rows - 1) * gap;
  const startX = -(gridW / 2), startY = -(gridH / 2);
  const cx = 1560, cy = H / 2, rot = -13;

  let tiles = "";
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const uri = uris[i % Math.max(1, uris.length)] || null;
      const x = startX + c * (pw + gap), y = startY + r * (ph + gap);
      if (!uri) {
        tiles += `<rect x="${x}" y="${y}" width="${pw}" height="${ph}" rx="${rx}" fill="rgba(255,255,255,0.35)"/>`;
        continue;
      }
      tiles += `
      <rect x="${x}" y="${y}" width="${pw}" height="${ph}" rx="${rx}" fill="#ffffff" filter="url(#gsh)"/>
      <image x="${x}" y="${y}" width="${pw}" height="${ph}" preserveAspectRatio="xMidYMid slice" href="${uri}" clip-path="url(#gc${i})"/>
      <clipPath id="gc${i}"><rect x="${x}" y="${y}" width="${pw}" height="${ph}" rx="${rx}"/></clipPath>`;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><style>${fontFace}</style>
    <filter id="gsh" x="-25%" y="-25%" width="150%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="18" flood-color="rgba(0,0,0,0.22)"/>
    </filter>
    <filter id="tsh" x="-20%" y="-40%" width="140%" height="200%">
      <feDropShadow dx="0" dy="8" stdDeviation="14" flood-color="rgba(0,0,0,0.35)"/>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="${baseHex}"/>
  <g transform="translate(${cx} ${cy}) rotate(${rot})">${tiles}</g>
  ${titleBlock(zhName, enName, 112, H / 2 - 30, "#ffffff", "rgba(255,255,255,0.95)", 150, true)}
</svg>`;
}

/** 风格4 center 居中标题 —— 鲜艳渐变纯色底 + 居中大标题与英文副标题（参考图4） */
function buildCenterSvg(theme, zhName, enName, fontFace) {
  const base = vivid(theme);
  const d1 = hex(shift(base, 34));
  const d2 = hex(shift(base, -26));
  const s = 172;
  let out = `<text x="${W / 2}" y="${H / 2 - 20}" font-family="'${FONT_ZH}'" font-size="${s}" fill="#ffffff" font-weight="bold" text-anchor="middle" letter-spacing="6">${esc(zhName)}</text>`;
  if (enName) {
    // 英文过长时拆成两行居中
    const words = enName.split(/\s+/).filter(Boolean);
    let lines = [enName];
    if (enName.length > 16 && words.length > 1) {
      const mid = Math.ceil(words.length / 2);
      lines = [words.slice(0, mid).join(" "), words.slice(mid).join(" ")];
    }
    lines.forEach((line, i) => {
      out += `<text x="${W / 2}" y="${H / 2 - 20 + s * 0.55 + i * Math.round(s * 0.42)}" font-family="'${FONT_EN}'" font-size="${Math.round(s * 0.3)}" fill="rgba(255,255,255,0.94)" text-anchor="middle" letter-spacing="10" font-weight="bold">${esc(line)}</text>`;
    });
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><style>${fontFace}</style>
    <linearGradient id="nbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${d1}"/>
      <stop offset="1" stop-color="${d2}"/>
    </linearGradient>
    <radialGradient id="nglow" cx="0.5" cy="0.42" r="0.72">
      <stop offset="0" stop-color="rgba(255,255,255,0.10)"/>
      <stop offset="1" stop-color="rgba(255,255,255,0)"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#nbg)"/>
  <rect width="${W}" height="${H}" fill="url(#nglow)"/>
  ${out}
</svg>`;
}

/** 风格5 split 左右分栏 —— 左侧主题纯色标题区 + 右侧海报满幅（v7 新增） */
function buildSplitSvg(uri, theme, zhName, enName, fontFace) {
  const base = vivid(theme, 0.58, 0.40);
  const d1 = hex(shift(base, 30));
  const d2 = hex(shift(base, -34));
  const leftW = 780;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><style>${fontFace}</style>
    <linearGradient id="sbg" x1="0" y1="0" x2="0.9" y2="1">
      <stop offset="0" stop-color="${d1}"/>
      <stop offset="1" stop-color="${d2}"/>
    </linearGradient>
    <linearGradient id="sfade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="rgba(0,0,0,0.45)"/>
      <stop offset="0.28" stop-color="rgba(0,0,0,0.10)"/>
      <stop offset="1" stop-color="rgba(0,0,0,0)"/>
    </linearGradient>
    <filter id="tsh" x="-20%" y="-40%" width="140%" height="200%">
      <feDropShadow dx="0" dy="8" stdDeviation="14" flood-color="rgba(0,0,0,0.35)"/>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#sbg)"/>
  ${uri
      ? `<image x="${leftW}" y="0" width="${W - leftW}" height="${H}" preserveAspectRatio="xMidYMid slice" href="${uri}"/>
  <rect x="${leftW}" y="0" width="${W - leftW}" height="${H}" fill="url(#sfade)"/>`
      : `<rect x="${leftW}" y="0" width="${W - leftW}" height="${H}" fill="${hex(shift(base, -52))}"/>`}
  <rect x="${leftW - 1}" y="0" width="2" height="${H}" fill="rgba(255,255,255,0.18)"/>
  ${titleBlock(zhName, enName, 104, H / 2 - 24, "#ffffff", "rgba(255,255,255,0.9)", 126)}
</svg>`;
}

/** 风格6 film 胶片长条 —— 暗色底 + 倾斜胶片带内嵌海报 + 左上标题（v7 新增） */
function buildFilmSvg(uris, theme, zhName, enName, fontFace) {
  const dark = vivid(theme, 0.45, 0.10);
  const d1 = hex(shift(dark, 16));
  const d2 = hex(shift(dark, -6));

  // 胶片带：横向远超画布，整体倾斜，带上下打孔
  const bandH = 560, bandCy = 700, tilt = -3.2;
  const pw = 330, ph = 470, gap = 26, perH = 26, holeW = 34, holeH = 13, holeGap = 54;
  const stripCount = 5;
  const stripW = stripCount * (pw + gap);
  const startX = -Math.round(stripW / 2) + 120;

  let tiles = "";
  for (let i = 0; i < stripCount - 1; i++) {
    const uri = uris[i % Math.max(1, uris.length)] || null;
    const x = startX + i * (pw + gap);
    const y = -(ph / 2);
    if (!uri) continue;
    tiles += `
      <rect x="${x - 5}" y="${y - 5}" width="${pw + 10}" height="${ph + 10}" rx="10" fill="rgba(255,255,255,0.10)"/>
      <image x="${x}" y="${y}" width="${pw}" height="${ph}" preserveAspectRatio="xMidYMid slice" href="${uri}" clip-path="url(#fc${i})"/>
      <clipPath id="fc${i}"><rect x="${x}" y="${y}" width="${pw}" height="${ph}" rx="6"/></clipPath>`;
  }

  // 打孔：沿胶片带上下边缘
  let holes = "";
  for (let i = 0; i < stripCount * 2 + 4; i++) {
    const hx = startX - 120 + i * holeGap;
    holes += `<rect x="${hx}" y="${-(bandH / 2) + 16}" width="${holeW}" height="${holeH}" rx="5" fill="rgba(255,255,255,0.22)"/>`;
    holes += `<rect x="${hx}" y="${bandH / 2 - 16 - holeH}" width="${holeW}" height="${holeH}" rx="5" fill="rgba(255,255,255,0.22)"/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><style>${fontFace}</style>
    <linearGradient id="fbg" x1="0" y1="0" x2="0.7" y2="1">
      <stop offset="0" stop-color="${d1}"/>
      <stop offset="1" stop-color="${d2}"/>
    </linearGradient>
    <radialGradient id="fglow" cx="0.30" cy="0.62" r="0.62">
      <stop offset="0" stop-color="rgba(255,255,255,0.12)"/>
      <stop offset="1" stop-color="rgba(255,255,255,0)"/>
    </radialGradient>
    <filter id="tsh" x="-20%" y="-40%" width="140%" height="200%">
      <feDropShadow dx="0" dy="8" stdDeviation="14" flood-color="rgba(0,0,0,0.45)"/>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#fbg)"/>
  <rect width="${W}" height="${H}" fill="url(#fglow)"/>
  <g transform="translate(960 ${bandCy}) rotate(${tilt})">
    <rect x="${-W}" y="${-(bandH / 2)}" width="${W * 2}" height="${bandH}" fill="rgba(255,255,255,0.055)" stroke="rgba(255,255,255,0.10)" stroke-width="2"/>
    ${holes}
    ${tiles}
  </g>
  ${titleBlock(zhName, enName, 104, 250, "#ffffff", "rgba(255,255,255,0.9)", 138, true)}
</svg>`;
}

/** 影片统一风格海报（2:3 竖版，保留能力，主流程未用） */
async function generateItemPoster(item) {
  const w = 800, h = 1200;
  const fontFace = getFontFace();
  let bgUri = null;
  if (item.posterPath) {
    try {
      const buf = await sharp(item.posterPath).resize(w, h, { fit: "cover", position: "centre" }).modulate({ saturation: 0.6, brightness: 0.92 }).blur(15).jpeg({ quality: 78 }).toBuffer();
      bgUri = `data:image/jpeg;base64,${buf.toString("base64")}`;
    } catch (e) {}
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs><style>${fontFace}</style></defs>
  <rect width="${w}" height="${h}" fill="#1b2029"/>
  ${bgUri ? `<image x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="${bgUri}"/>` : ""}
  <rect x="40" y="40" width="${w - 80}" height="${h - 80}" fill="none" stroke="rgba(255,255,255,0.3)" stroke-width="3" rx="8"/>
  <text x="${w / 2}" y="${h / 2}" font-family="'${FONT_ZH}'" font-size="84" fill="#fff" font-weight="bold" text-anchor="middle">${esc(item.title)}</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/* =========================== 导出格式（PNG / JPG / 动态GIF） =========================== */

async function makeAnimatedGif(pngBuffer, opts = {}) {
  if (!gifenc) return null;
  try {
    const frames = Math.max(6, Math.min(24, opts.frames || 12));
    const delay = opts.delay || 90;
    const outW = opts.width || 960;
    const meta = await sharp(pngBuffer).metadata();
    const outH = Math.round((outW * (meta.height || 1080)) / (meta.width || 1920));
    const bw = outW * 2, bh = outH * 2;
    const base = await sharp(pngBuffer).resize(bw, bh, { fit: "cover", position: "centre" }).ensureAlpha().raw().toBuffer();
    const { GIFEncoder, quantize, applyPalette } = gifenc;
    const enc = GIFEncoder();
    for (let i = 0; i < frames; i++) {
      const t = frames === 1 ? 0 : i / (frames - 1);
      const scale = 1 + 0.14 * t;
      const cw = Math.max(2, Math.round(bw / scale)), ch = Math.max(2, Math.round(bh / scale));
      const drift = Math.round((bw - cw) * (0.5 + 0.25 * Math.sin(t * Math.PI * 2)));
      const left = Math.max(0, Math.min(bw - cw, drift)), top = Math.max(0, Math.round((bh - ch) / 2));
      const { data } = await sharp(base, { raw: { width: bw, height: bh, channels: 4 } })
        .extract({ left, top, width: cw, height: ch }).resize(outW, outH).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const palette = quantize(data, 256);
      const index = applyPalette(data, palette);
      enc.writeFrame(index, outW, outH, { palette, delay, repeat: 0 });
    }
    enc.finish();
    return Buffer.from(enc.bytes());
  } catch (e) { return null; }
}
async function encodeCover(pngBuffer, format) {
  const fmt = normalizeFormat(format);
  if (fmt === "jpg") return { buffer: await sharp(pngBuffer).jpeg({ quality: 92 }).toBuffer(), ext: "jpg", format: "jpg" };
  if (fmt === "gif") {
    const g = await makeAnimatedGif(pngBuffer);
    if (g) return { buffer: g, ext: "gif", format: "gif" };
    return { buffer: pngBuffer, ext: "png", format: "png" };
  }
  if (fmt === "webp") return { buffer: await sharp(pngBuffer).webp({ quality: 90 }).toBuffer(), ext: "webp", format: "webp" };
  return { buffer: pngBuffer, ext: "png", format: "png" };
}
async function exportCover(pngBuffer, basePathNoExt, format) {
  const enc = await encodeCover(pngBuffer, format);
  const p = basePathNoExt.replace(/\.(png|jpe?g|gif|webp)$/i, "") + "." + enc.ext;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, enc.buffer);
  return { path: p, format: enc.format, bytes: enc.buffer.length };
}

module.exports = {
  generateLibraryBanner, generateItemPoster, extractThemeColor, resolveFontDir,
  makeAnimatedGif, encodeCover, exportCover, normalizeFormat, normalizeStyle, FORMATS, STYLES,
};
