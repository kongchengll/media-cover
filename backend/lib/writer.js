/**
 * 媒体库封面写入器（v3 修复版）
 *
 * 实地排查（2026-10-09/10）确认的飞牛影视规则：
 *  1) item.posters 存的是「相对 img 目录」的路径，形如 /{xx}/{yy}/{文件名}
 *     —— 带前导斜杠、不带 img/ 前缀（对照其它影片条目：/05/05/poster-xxx.webp、/b2/19/local-xxx.jpg）。
 *     之前写成 img/{xx}/{yy}/xxx.webp 多了 img/ 前缀，影视解析成 .../img/img/... 找不到 → 媒体库墙灰块。
 *  2) 媒体库「自定义封面」文件名用 upload_poster_<hash>.webp（刮削海报才是 poster-<hash>.webp）。
 *  3) 封面文件实际落盘位置：/{metaDir}/img/{xx}/{yy}/{文件名}。
 *  4) poster_type：0=单图（Single）。
 *
 * 上传格式：由调用方按用户所选格式编码（png/jpg/gif）后传入，文件名与 DB 路径同步使用该扩展名。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const sharp = require("sharp");
const { execFileSync } = require("child_process");

/** 定位影视应用数据目录 */
function mediaDataDir() {
  if (process.env.TRIM_MEDIA_DATA) return process.env.TRIM_MEDIA_DATA;
  return "/usr/local/apps/@appdata/trim.media";
}

function metaDir() {
  if (process.env.TRIM_META_DIR) return process.env.TRIM_META_DIR;
  return null;
}

/** 封面文件名 + DB 相对路径（/{xx}/{yy}/upload_poster_<md5(guid)>[_<内容指纹>].<ext>）
 *  内容指纹让文件名随封面内容变化 → 换风格后 URL 变化，避免影视/浏览器命中旧缓存图。 */
function coverRelPath(guid, ext = "webp", contentHash = "") {
  const e = String(ext || "webp").replace(/^\./, "").toLowerCase();
  const h = crypto.createHash("md5").update("media-cover:" + String(guid)).digest("hex");
  const x = h.slice(0, 2);
  const y = h.slice(2, 4);
  const suffix = contentHash ? `_${String(contentHash).slice(0, 8)}` : "";
  const file = `upload_poster_${h}${suffix}.${e}`;
  return { hash: h, x, y, file, rel: `/${x}/${y}/${file}` };
}

/** 兼容旧导出名 */
function imageRelPath(guid) {
  const c = coverRelPath(guid);
  return { rel: c.rel, x: c.x, y: c.y };
}

function imgRootFromPath(libPath, fallbackMetaDir) {
  if (libPath) {
    const vol = String(libPath).match(/^\/vol\d+/);
    if (vol) return `${vol}/@appmeta/trim.media/img`;
  }
  if (fallbackMetaDir) return `${fallbackMetaDir.replace(/\/$/, "")}/img`;
  return null;
}

/** 探测实际存在的 trim.media img 目录：优先含 database/trimmedia.db 的卷 */
function discoverImgRoot() {
  for (let i = 1; i <= 9; i++) {
    const dbPath = `/vol${i}/@appmeta/trim.media/database/trimmedia.db`;
    try { if (fs.existsSync(dbPath)) return `/vol${i}/@appmeta/trim.media/img`; } catch (e) {}
  }
  for (let i = 1; i <= 9; i++) {
    const imgDir = `/vol${i}/@appmeta/trim.media/img`;
    try {
      if (fs.existsSync(imgDir)) {
        for (const entry of fs.readdirSync(imgDir)) {
          const subDir = path.join(imgDir, entry);
          try {
            if (fs.statSync(subDir).isDirectory() && fs.readdirSync(subDir).length > 0) return imgDir;
          } catch (e) {}
        }
      }
    } catch (e) {}
  }
  for (let i = 1; i <= 9; i++) {
    const p = `/vol${i}/@appmeta/trim.media/img`;
    try { if (fs.existsSync(p)) return p; } catch (e) {}
  }
  return null;
}

async function toWebp(input) {
  return sharp(input).webp({ quality: 90 }).toBuffer();
}

/** 清除影视缩略图缓存（当前 + 历史命名的所有变体） */
function clearThumbCache(imgRoot, x, y, guid, file) {
  let cleared = 0;
  try {
    const trimMediaRoot = path.dirname(imgRoot);
    const base = crypto.createHash("md5").update("media-cover:" + String(guid)).digest("hex");
    // 前缀不带扩展名 → 同时覆盖 <base>.ext 与 <base>_<content>.ext
    const prefixes = [`upload_poster_${base}`, `poster-${guid}.`];
    const dirs = new Set([path.join(trimMediaRoot, "cache", "img", x, y)]);
    const og = String(guid).replace(/-/g, "");
    dirs.add(path.join(trimMediaRoot, "cache", "img", og.slice(0, 2), og.slice(2, 4)));
    for (const dir of dirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const f of fs.readdirSync(dir)) {
          if (prefixes.some((p) => f.startsWith(p))) {
            try { fs.rmSync(path.join(dir, f), { force: true }); cleared++; } catch (e) {}
          }
        }
      } catch (e) {}
    }
  } catch (e) {}
  return cleared;
}

function buildDbScript() {
  return `
import sqlite3, sys, json
db, guid, rel = sys.argv[1], sys.argv[2], sys.argv[3]
con = sqlite3.connect("file:" + db + "?mode=rw", uri=True)
con.execute("PRAGMA busy_timeout=15000")
cur = con.cursor()
try:
    cols = [r[1] for r in cur.execute("PRAGMA table_info(item)").fetchall()]
    print("DBG_COLS=" + json.dumps(cols)[:400])
    samples = cur.execute("SELECT type, substr(posters,1,120) FROM item WHERE posters IS NOT NULL AND posters != '' LIMIT 12").fetchall()
    print("DBG_SAMPLES=" + json.dumps(samples, ensure_ascii=False))
    use_json = any((s[1] or '').strip().startswith('[') for s in samples)
    val = json.dumps([rel], ensure_ascii=False) if use_json else rel
    print("DBG_USE_JSON=" + ("1" if use_json else "0"))
    sel = ["posters"]
    for c in ("poster_type", "poster_width", "poster_height"):
        if c in cols:
            sel.append(c)
    row = cur.execute("SELECT " + ",".join(sel) + " FROM item WHERE guid=? AND type='MediaDB'", (guid,)).fetchone()
    print("DBG_BEFORE=" + json.dumps(row, ensure_ascii=False))
    if row is None:
        print("NO_MDB"); sys.exit(2)
    sets = ["posters=?"]
    args = [val]
    if "poster_width" in cols: sets.append("poster_width=1920")
    if "poster_height" in cols: sets.append("poster_height=1080")
    if "poster_type" in cols: sets.append("poster_type=0")
    cur.execute("UPDATE item SET " + ",".join(sets) + " WHERE guid=?", args + [guid])
    con.commit()
    row2 = cur.execute("SELECT posters FROM item WHERE guid=? AND type='MediaDB'", (guid,)).fetchone()
    print("DBG_AFTER=" + json.dumps(row2, ensure_ascii=False))
    print("OK")
except Exception as e:
    print("ERR", e); sys.exit(1)
finally:
    con.close()
`;
}

/**
 * 写入媒体库封面
 * @param {object} opts { guid, cover:Buffer(已按目标格式编码), ext, imgRoot, dbPath, python, dryRun }
 */
async function writeMediaDbPoster(opts) {
  const { guid, cover, imgRoot, dryRun = false } = opts;
  const ext = String(opts.ext || "webp").replace(/^\./, "").toLowerCase();
  if (!guid || !cover) throw new Error("guid 与 cover 必填");
  if (!imgRoot) throw new Error("imgRoot 必填（trim.media 的 img 目录）");

  const contentHash = crypto.createHash("md5").update(cover).digest("hex").slice(0, 8);
  const c = coverRelPath(guid, ext, contentHash);
  const absPath = path.join(imgRoot, c.x, c.y, c.file);

  if (dryRun) return { relPath: c.rel, absPath, dbUpdated: false, dryRun: true, ext, contentHash };

  // 1. 写图片
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, cover);

  // 1.5 清理同一媒体库的旧封面文件（旧的无指纹名 + 旧 poster- 名 + 旧分片目录）
  try {
    const base = c.hash;
    const dirs = new Set([path.dirname(absPath)]);
    const og = String(guid).replace(/-/g, "");
    dirs.add(path.join(imgRoot, og.slice(0, 2), og.slice(2, 4)));
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (f === c.file) continue;
        if (f.startsWith(`upload_poster_${base}`) || f.startsWith(`poster-${guid}.`)) {
          try { fs.rmSync(path.join(dir, f), { force: true }); } catch (e) {}
        }
      }
    }
  } catch (e) {}

  // 2. 清缓存（含旧命名）
  const cacheCleared = clearThumbCache(imgRoot, c.x, c.y, guid, c.file);

  // 3. 更新数据库（posters = /{xx}/{yy}/{file}）
  const dbPath = opts.dbPath || path.join(mediaDataDir(), "database", "trimmedia.db");
  const python = opts.python || findPython();
  let stdout = "";
  try {
    stdout = execFileSync(python, ["-c", buildDbScript(), dbPath, guid, c.rel], { encoding: "utf8", timeout: 30000 });
  } catch (e) {
    // 不用 e.message：execFileSync 的 message 会把整段 python 脚本拼进去，日志会爆
    const detail = (e.stderr || e.stdout || "").toString().trim() || `exit ${e.status == null ? "?" : e.status}`;
    throw new Error(`数据库更新失败: ${detail.slice(0, 300)}`);
  }
  if (!/OK/.test(stdout)) throw new Error(`数据库更新异常: ${stdout.trim().slice(0, 300)}`);

  // 4. 验证
  if (!fs.existsSync(absPath)) throw new Error(`图片写入验证失败: ${absPath} 不存在`);
  const fileSize = fs.statSync(absPath).size;
  if (fileSize < 100) throw new Error(`图片写入验证失败: ${absPath} 仅 ${fileSize} 字节`);

  return { relPath: c.rel, absPath, dbUpdated: true, bytes: cover.length, cacheCleared, verified: true, fileSize, ext, dbg: stdout.trim() };
}

function findPython() {
  const candidates = [
    process.env.TRIM_PYTHON && path.join(process.env.TRIM_PYTHON, "python3"),
    "/var/apps/python312/target/bin/python3",
    "/usr/bin/python3",
    "python3",
  ];
  for (const cand of candidates) {
    try { execFileSync(cand, ["-c", "import sqlite3"], { stdio: "ignore", timeout: 5000 }); return cand; } catch (e) {}
  }
  throw new Error("找不到可用的 python3（需要内置 sqlite3 模块）");
}

function listMediaDbs(dbPath, python) {
  const script = `
import sqlite3, sys, json
db = sys.argv[1]
con = sqlite3.connect("file:" + db + "?mode=ro", uri=True)
try:
    cols = [r[1] for r in con.execute("PRAGMA table_info(item)").fetchall()]
    sel = ["guid", "title", "path", "posters"]
    for c in ("poster_type",):
        if c in cols: sel.append(c)
    cur = con.execute("SELECT " + ",".join(sel) + " FROM item WHERE type='MediaDB'")
    rows = []
    for r in cur.fetchall():
        d = {"guid": r[0], "title": r[1], "path": r[2], "posters": r[3]}
        if len(r) > 4: d["poster_type"] = r[4]
        rows.append(d)
    print(json.dumps(rows, ensure_ascii=False))
except Exception as e:
    print("ERR", e); sys.exit(1)
finally:
    con.close()
`;
  const dbPath2 = dbPath || path.join(mediaDataDir(), "database", "trimmedia.db");
  try {
    const out = execFileSync(python || findPython(), ["-c", script, dbPath2], { encoding: "utf8", timeout: 30000 });
    return JSON.parse(out.trim());
  } catch (e) {
    const detail = (e.stderr || e.stdout || "").toString().trim() || `exit ${e.status == null ? "?" : e.status}`;
    throw new Error(`媒体库列表查询失败: ${detail.slice(0, 300)}`);
  }
}

module.exports = { writeMediaDbPoster, listMediaDbs, imageRelPath, coverRelPath, imgRootFromPath, discoverImgRoot, toWebp, findPython, mediaDataDir };
