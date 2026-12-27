/**
 * 运行历史记录（持久化到 TRIM_PKGVAR/history.json）
 *
 * 只保留「已完成任务」的结果快照，用于界面「历史记录」展示；
 * 不记录当前任务的实时计数（那是运行状态的事）。
 */
const fs = require("fs");
const path = require("path");
const configMod = require("./config");

const MAX_ENTRIES = 50;
let cache = null;

function filePath() {
  return path.join(configMod.dataDir(), "history.json");
}

function load() {
  if (cache) return cache;
  try {
    if (fs.existsSync(filePath())) {
      const arr = JSON.parse(fs.readFileSync(filePath(), "utf8"));
      cache = Array.isArray(arr) ? arr.filter(isValid) : [];
    } else {
      cache = [];
    }
  } catch (e) {
    cache = [];
  }
  return cache;
}

function isValid(e) {
  return e && typeof e === "object" && e.at;
}

function save(list) {
  cache = list.slice(0, MAX_ENTRIES);
  try {
    const dir = configMod.dataDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath(), JSON.stringify(cache, null, 2), "utf8");
  } catch (e) {
    console.error("[history] 写入失败", e.message);
  }
  return cache;
}

/** 追加一条运行记录 */
function add(result) {
  const list = load().slice();
  const errors = Array.isArray(result.errors) ? result.errors : [];
  const started = result.started ? new Date(result.started).getTime() : Date.now();
  const finished = result.finished ? new Date(result.finished).getTime() : Date.now();
  list.unshift({
    id: `${finished}-${Math.random().toString(36).slice(2, 7)}`,
    at: result.finished || new Date().toISOString(),
    trigger: result.trigger || "manual",
    libraries: result.libraries || 0,
    banners: result.banners || 0,
    updates: result.updates || 0,
    pending: result.pending || 0,
    errorCount: errors.length,
    errorSample: errors.slice(0, 3).map((s) => String(s).slice(0, 200)),
    durationMs: Math.max(0, finished - started),
  });
  return save(list);
}

function list(limit = 10) {
  const n = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 10));
  return load().slice(0, n);
}

function clear() {
  return save([]);
}

module.exports = { add, list, clear, filePath };
