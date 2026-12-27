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
    con.execute("BEGIN IMMEDIATE")
    row = cur.execute("SELECT posters FROM item WHERE guid=? AND type='MediaDB'", (guid,)).fetchone()
    if row is None:
        raise ValueError("NO_MDB")
    sample = row[0] or next((r[0] for r in cur.execute("SELECT posters FROM item WHERE type='MediaDB' AND posters IS NOT NULL AND posters!='' LIMIT 1")), '')
    val = json.dumps([rel]) if sample.strip().startswith('[') else rel
    changes = {"posters":val, "poster_width":int(sys.argv[4]), "poster_height":int(sys.argv[5]), "poster_type":0}
    keys = [k for k in changes if k in cols]
    cur.execute("UPDATE item SET " + ",".join(k+"=?" for k in keys) + " WHERE guid=? AND type='MediaDB'", [changes[k] for k in keys]+[guid])
    if cur.rowcount != 1 or cur.execute("SELECT posters FROM item WHERE guid=? AND type='MediaDB'",(guid,)).fetchone() != (val,):
        raise ValueError("VERIFY_FAILED")
    con.commit()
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

  if (!['png','gif','jpg','webp'].includes(ext)) throw new Error('不支持的图片格式');
  const {width,height} = await sharp(cover).metadata();
  if (!width || !height || cover.length<100) throw new Error('封面无效');
  const dbPath = opts.dbPath || path.join(mediaDataDir(), 'database', 'trimmedia.db');
  const python = opts.python || findPython();
  fs.mkdirSync(path.dirname(absPath), {recursive:true});
  const tmp = `${absPath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp,cover,{flag:'wx'});
    if (fs.statSync(tmp).size !== cover.length) throw new Error('图片写入不完整');
    fs.renameSync(tmp,absPath);
  } finally { fs.rmSync(tmp,{force:true}); }
  // 先提交并核验引用，再清缓存。超时可能发生在提交后，不能贸然删除新文件。
  try {
    const reply = execFileSync(python,['-c',buildDbScript(),dbPath,guid,c.rel,String(width),String(height)],{encoding:'utf8',timeout:30000});
    if (reply.trim() !== 'OK') throw new Error(reply.trim());
  } catch(e) { throw new Error(`数据库更新失败: ${String(e.stdout || e.message).slice(0,240)}`); }
  const cacheCleared = clearThumbCache(imgRoot,c.x,c.y,guid,c.file);
  // 只清理由本套件生成且带指纹的旧图，不删除飞牛原始海报。
  try {
    for (const f of fs.readdirSync(path.dirname(absPath))) {
      if (f!==c.file && f.startsWith(`upload_poster_${c.hash}_`) && /_[a-f0-9]{8}\.(png|gif|webp|jpg)$/.test(f)) {
        fs.rmSync(path.join(path.dirname(absPath),f),{force:true});
      }
    }
  } catch { /* 清理失败不影响已提交的写入 */ }
  return {relPath:c.rel, absPath, dbUpdated:true, bytes:cover.length,cacheCleared,verified:true,fileSize:cover.length,ext};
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
    throw new Error(`媒体库列表查询失败: ${(e.stdout || e.message || "").toString().slice(0, 300)}`);
  }
}

module.exports = { writeMediaDbPoster, listMediaDbs, imageRelPath, coverRelPath, imgRootFromPath, discoverImgRoot, toWebp, findPython, mediaDataDir };
