/**
 * 字体解析与注册
 *
 * 背景：sharp 的 SVG 渲染走 librsvg，它**不认** SVG 里的 @font-face，
 * 只按 fontconfig 里的「已安装字体族名」找字体；fnOS 上不保证有中文字体，
 * 不注册就会渲染成方框/空白。这里在 require("sharp") 之前：
 *   1. 找到随包字体文件（backend/fonts/ 下）
 *   2. 生成一份 fontconfig 配置（把字体目录挂进去，缓存写到可写目录）
 *   3. 通过 FONTCONFIG_FILE 指向它
 * 然后把真实的字体族名交给 covergen 拼进 SVG 的 font-family。
 */
const fs = require("fs");
const path = require("path");
const configMod = require("./config");

const FONT_CANDIDATES = ["chaohei.ttf", "chaohei.otf", "NotoSansSC-Bold.otf", "NotoSansSC-Regular.otf", "font.otf", "font.ttf"];

function fontDir() {
  if (process.env.TRIM_APPDEST) {
    const p = path.join(process.env.TRIM_APPDEST, "server", "fonts");
    if (fs.existsSync(p)) return p;
  }
  return path.join(__dirname, "..", "fonts");
}

/** 选用的字体文件：优先自备 chaohei，其次随包 Noto，最后目录中排序第一个 */
function pickFontFile() {
  const dir = fontDir();
  for (const c of FONT_CANDIDATES) {
    const p = path.join(dir, c);
    if (fs.existsSync(p)) return p;
  }
  try {
    const fonts = fs.readdirSync(dir).filter((x) => /\.(ttf|otf)$/i.test(x)).sort();
    if (fonts.length) return path.join(dir, fonts[0]);
  } catch (e) {}
  return null;
}

/** 解析字体 name 表（nameID=1 族名），优先 Windows 英文记录 */
function readFamilyName(file) {
  try {
    const buf = fs.readFileSync(file);
    if (buf.length < 12) return null;
    const numTables = buf.readUInt16BE(4);
    let nameOff = -1;
    for (let i = 0; i < numTables; i++) {
      const o = 12 + i * 16;
      if (buf.toString("ascii", o, o + 4) === "name") {
        nameOff = buf.readUInt32BE(o + 8);
        break;
      }
    }
    if (nameOff < 0 || nameOff + 6 > buf.length) return null;
    const count = buf.readUInt16BE(nameOff + 2);
    const strOff = nameOff + buf.readUInt16BE(nameOff + 4);
    let fallback = null;
    for (let i = 0; i < count; i++) {
      const r = nameOff + 6 + i * 12;
      const platform = buf.readUInt16BE(r);
      const lang = buf.readUInt16BE(r + 4);
      const nameId = buf.readUInt16BE(r + 6);
      const len = buf.readUInt16BE(r + 8);
      const off = buf.readUInt16BE(r + 10);
      if (nameId !== 1) continue;
      const raw = buf.slice(strOff + off, strOff + off + len);
      let text = null;
      if (platform === 3 || platform === 0) {
        const copy = Buffer.from(raw);
        if (copy.length % 2 === 0) copy.swap16(); // name 表是 UTF-16BE
        text = copy.toString("utf16le");
      } else if (platform === 1) {
        text = raw.toString("latin1");
      }
      if (!text) continue;
      text = text.replace(/\0/g, "").trim();
      if (!text) continue;
      if (platform === 3 && lang === 0x409) return text;
      if (!fallback) fallback = text;
    }
    return fallback;
  } catch (e) {
    return null;
  }
}

function escapeXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

let registered = null;

function init() {
  if (registered) return registered;
  const file = pickFontFile();
  const family = file ? (readFamilyName(file) || "Noto Sans SC") : null;
  if (file) {
    try {
      const cfgDir = path.join(configMod.dataDir(), "fontconfig");
      const cacheDir = path.join(cfgDir, "cache");
      fs.mkdirSync(cacheDir, { recursive: true });
      const p = (x) => x.replace(/\\/g, "/");
      const xml = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>${escapeXml(p(fontDir()))}</dir>
  <cachedir>${escapeXml(p(cacheDir))}</cachedir>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
</fontconfig>
`;
      const cfgPath = path.join(cfgDir, "fonts.conf");
      fs.writeFileSync(cfgPath, xml, "utf8");
      if (!process.env.FONTCONFIG_FILE) process.env.FONTCONFIG_FILE = cfgPath;
    } catch (e) {
      // 配置写失败不影响主流程（退回系统字体）
    }
  }
  registered = { file, family: family || "sans-serif" };
  return registered;
}

module.exports = { init, fontDir, pickFontFile, readFamilyName };
