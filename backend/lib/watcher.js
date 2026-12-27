/**
 * 媒体入库监听（轮询版，适配挂载盘 / 网络存储）
 *
 * 为什么不直接用 fs.watch：
 *  fnOS 的媒体库常挂在 SMB/NFS 或 @appmeta 下，inotify 在部分挂载上不可靠，
 *  递归 watch 在低版本内核也有坑。这里用「轻量轮询 + 快照比对」：
 *  只看媒体库根目录的一级条目（子目录 = 影片/剧集，或根下的视频文件），
 *  每次只 stat 一层，几百个条目也几乎没有开销。
 *
 * 判定规则：
 *  - 首次扫描只建立基线，不触发（避免服务启动就狂跑一遍）
 *  - 新增条目 / 条目内文件数变化（新增集数）→ 触发
 *  - 删除不触发；触发后有冷却，避免批量拷贝时反复触发
 */
const fs = require("fs");
const path = require("path");

const VIDEO_EXT = [
  ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".ts", ".m4v",
  ".rmvb", ".rm", ".mpeg", ".mpg", ".m2ts", ".iso", ".bdmv", ".ogg",
];

const state = {
  timer: null,
  baseline: null,
  lastCheck: null,
  lastFire: null,
  lastAdded: [],
  intervalSec: 0,
};

function isVideo(name) {
  return VIDEO_EXT.includes(path.extname(name).toLowerCase());
}

/** 单个根目录的条目快照：name -> 签名 */
function snapshotRoot(root) {
  const map = new Map();
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    return map;
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.name.startsWith(".") || ent.name.startsWith("@")) continue;
    try {
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        // 子目录 = 一个条目；mtime 变化即代表内部增删文件（新增一集也会变）
        map.set(ent.name, `d:${Math.round(st.mtimeMs)}`);
      } else if (st.isFile() && isVideo(ent.name)) {
        map.set(ent.name, `f:${st.size}:${Math.round(st.mtimeMs)}`);
      }
    } catch (e) {
      // 条目正在被写入/删除，跳过本轮
    }
  }
  return map;
}

/** 全量快照：root|name -> sig */
function snapshot(roots) {
  const all = new Map();
  for (const root of roots || []) {
    if (!root) continue;
    for (const [name, sig] of snapshotRoot(root).entries()) {
      all.set(`${root}|${name}`, sig);
    }
  }
  return all;
}

function diff(current) {
  if (!state.baseline) return [];
  const added = [];
  for (const [key, sig] of current.entries()) {
    if (!state.baseline.has(key) || state.baseline.get(key) !== sig) {
      const idx = key.indexOf("|");
      added.push({ root: key.slice(0, idx), name: key.slice(idx + 1) });
    }
  }
  return added;
}

function tick(getRoots, onNew, cfg) {
  const roots = (getRoots() || []).filter(Boolean);
  if (!roots.length) return;
  const current = snapshot(roots);
  state.lastCheck = new Date().toISOString();

  if (!state.baseline) {
    state.baseline = current;
    return;
  }

  const added = diff(current);
  state.baseline = current;
  if (!added.length) return;

  const cooldownMs = Math.max(1, Number(cfg.watchCooldownMin) || 10) * 60 * 1000;
  const since = state.lastFire ? Date.now() - new Date(state.lastFire).getTime() : Infinity;
  if (since < cooldownMs) {
    state.lastAdded = added;
    return; // 冷却中：只记下变化，不再触发
  }

  state.lastFire = new Date().toISOString();
  state.lastAdded = added;
  onNew(added);
}

/**
 * 启动监听
 * @param {object} cfg 配置（watchIntervalMin / watchCooldownMin）
 * @param {function} getRoots 返回当前媒体库根目录数组
 * @param {function} onNew 发现入库条目时回调，参数为 [{root,name}]
 */
function start(cfg, getRoots, onNew) {
  stop();
  if (!cfg || !cfg.watchEnabled) return { running: false };
  const intervalSec = Math.max(60, Math.min(3600, (Number(cfg.watchIntervalMin) || 3) * 60));
  state.intervalSec = intervalSec;
  // 起步先建基线（延迟 3 秒，等目录挂载就绪）
  state.initialScan = setTimeout(() => {
    try {
      state.baseline = snapshot((getRoots() || []).filter(Boolean));
      state.lastCheck = new Date().toISOString();
    } catch (e) {}
  }, 3000);
  state.timer = setInterval(() => {
    try {
      tick(getRoots, onNew, cfg);
    } catch (e) {
      console.error("[watcher]", e.message);
    }
  }, intervalSec * 1000);
  state.timer.unref && state.timer.unref();
  return { running: true, intervalSec };
}

function stop() {
  clearTimeout(state.initialScan);
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  state.baseline = null;
  state.intervalSec = 0;
}

function status() {
  return {
    running: !!state.timer,
    intervalSec: state.intervalSec,
    lastCheck: state.lastCheck,
    lastFire: state.lastFire,
    lastAdded: state.lastAdded.slice(0, 10),
  };
}

module.exports = { start, stop, status, snapshot };
