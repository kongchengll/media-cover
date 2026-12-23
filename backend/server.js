/**
 * 影视封面套件 - 主服务
 *
 * 能力：
 * 1. 媒体库封面大图生成（四种风格，1920x1080）
 * 2. 自动写入飞牛影视：封面图写入 trim.media/img + 更新 item.posters 字段（媒体库墙立即生效）
 * 3. 定时全量更新（node-cron，默认每天凌晨 1 点）+ 手动一键触发
 *
 * 路由前缀：
 * - 本地开发：PORT（默认 5170）
 * - 飞牛统一网关：{TRIM_APPDEST}/app.sock，前缀 /app/media-cover
 * 双前缀：/api 与 ${GATEWAY_PREFIX}/api
 */
const express = require("express");
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const cron = require("node-cron");

const configMod = require("./lib/config");
const scanner = require("./lib/scanner");
const covergen = require("./lib/covergen");
const writer = require("./lib/writer");
const uiUpdater = require("./lib/uiupdater");
const history = require("./lib/history");
const watcher = require("./lib/watcher");

const app = express();
app.use(express.json({ limit: "5mb" }));

const GATEWAY_PREFIX = process.env.GATEWAY_PREFIX || "/app/media-cover";
const PORT = parseInt(process.env.PORT || "5170", 10);

// ============ 运行状态 ============
let state = {
  running: false,
  lastRun: null,
  lastResult: null,
  log: [],
};// 记录每个媒体库上次更新后的封面路径（用于验证封面是否真正变化）
const lastCoverSrcs = {};

function log(msg) {
  const line = `[${new Date().toLocaleString("zh-CN", { hour12: false })}] ${msg}`;
  state.log.push(line);
  if (state.log.length > 200) state.log = state.log.slice(-200);
  console.log(line);
}

// ============ 静态资源 ============
// 构建后前端在 server/public；本地未构建时直接回退到仓库的 frontend/ 源码
const builtPublic = path.join(__dirname, "public");
const publicDir = fs.existsSync(builtPublic) ? builtPublic : path.join(__dirname, "..", "frontend");
app.use(`${GATEWAY_PREFIX}/`, express.static(publicDir));
app.use("/", express.static(publicDir));

// ============ 辅助函数 ============
function api(handler) {
  return async (req, res) => {
    try {
      const data = await handler(req, res);
      res.json({ ok: true, data });
    } catch (e) {
      log(`❌ API 错误 ${req.method} ${req.path}: ${e.message}`);
      res.status(500).json({ ok: false, error: e.message });
    }
  };
}

function getGatewayUser(req) {
  return {
    uid: req.headers["x-trim-userid"],
    isAdmin: req.headers["x-trim-isadmin"] === "true",
    username: req.headers["x-trim-username"],
  };
}

// ============ 封面生成主流程 ============
async function runUpdate(trigger = "manual") {
  if (state.running) return { ok: true, data: { skipped: "已有任务在运行中" } };
  const cfg = configMod.loadConfig();
  state.running = true;
  const result = {
    trigger,
    started: new Date().toISOString(),
    libraries: 0,
    banners: 0,
    updates: 0,
    errors: [],
    details: [],
  };
  try {
    log(`🚀 开始全量更新（触发方式: ${trigger}）`);
    const mediaDirs = (cfg.mediaDirs || []).filter(Boolean);
    if (mediaDirs.length === 0) {
      result.errors.push("未配置媒体库目录");
      log("⚠️ 未配置媒体库目录，跳过扫描");
    }
    // 预加载影视媒体库列表（guid/title/path），用于 writer 直写匹配
    let mediaDbs = null;
    try {
      mediaDbs = await writer.listMediaDbs();
      log(`📋 影视媒体库: ${mediaDbs.map((d) => d.title).join(", ") || "无"}`);
      for (const d of mediaDbs) {
        log(`🔎 现有封面字段 [${d.title}] type=${d.poster_type} posters=${JSON.stringify((d.posters || "").slice(0, 160))}`);
      }
    } catch (e) {
      log(`⚠️ 读取影视媒体库失败（将回退界面更新）: ${e.message}`);
    }
    for (const root of mediaDirs) {
      const lib = scanner.scanLibrary(root);
      if (!lib) {
        result.errors.push(`目录不存在或无可识别影片: ${root}`);
        log(`⚠️ 跳过 ${root}`);
        continue;
      }
      result.libraries++;
      log(`📚 处理媒体库: ${lib.name}（${lib.items.length} 条目）`);

      // 媒体库封面生成（核心功能：每个媒体库一张 1920x1080 横幅封面）
      try {
        const zhName = (cfg.titleConfig || {})[lib.name]?.[0] || lib.name;
        const enName = (cfg.titleConfig || {})[lib.name]?.[1] || "";
        const banner = await covergen.generateLibraryBanner(lib, {
          style: cfg.style || "cards",
          zhName,
          enName,
        });
        result.banners++;
        const posterCount = lib.items.filter((i) => i.posterPath).length;
        // 按用户所选格式编码（png/jpg/gif），该格式同时用于「上传影视」与「另存目录」
        const fmt = covergen.normalizeFormat(cfg.outputFormat || "png");
        const enc = await covergen.encodeCover(banner, fmt);
        log(`✅ 媒体库封面生成: ${lib.name} (${(banner.length / 1024).toFixed(0)}KB→${enc.format.toUpperCase()} ${(enc.buffer.length / 1024).toFixed(0)}KB) 海报${posterCount}/${lib.items.length}`);

        // 优先 writer 直写（写 trim.media/img + 更新 sqlite posters，最可靠、不依赖影视 UI）
        let applied = false;
        if (mediaDbs && mediaDbs.length) {
          const mdb = mediaDbs.find((d) => d.title === lib.name);
            if (mdb && mdb.guid) {
              try {
                const imgRoot = cfg.metaDir
                  ? `${cfg.metaDir.replace(/\/$/, "")}/img`
                  : writer.discoverImgRoot()
                  || writer.imgRootFromPath(mdb.path, "");
                if (!imgRoot) throw new Error("无法定位 trim.media img 目录（需配置 metaDir 或影视元数据可访问）");
                log(`📝 imgRoot: ${imgRoot}（媒体库路径: ${mdb.path || "未知"}）`);
                const w = await writer.writeMediaDbPoster({ guid: mdb.guid, cover: enc.buffer, ext: enc.ext, imgRoot });
              applied = true;
              lastCoverSrcs[lib.name] = w.relPath;
              result.updates++;
              result.details.push(`已直写影视媒体库: ${lib.name} (${w.relPath}) 清缓存${w.cacheCleared}`);
              log(`✅ 已直写影视媒体库封面: ${lib.name} (${w.relPath}) 清缓存${w.cacheCleared} 文件${w.fileSize}B`);
              if (w.dbg) {
                for (const line of String(w.dbg).split("\n")) {
                  if (line.startsWith("DBG_")) log(`🔎 ${lib.name} ${line.slice(0, 500)}`);
                }
              }
            } catch (e) {
              result.errors.push(`直写失败 ${lib.name}: ${e.message}`);
              log(`⚠️ writer 直写失败 ${lib.name}: ${e.message}，回退界面更新`);
            }
          } else {
            log(`⚠️ 未在影视中匹配到媒体库「${lib.name}」，回退界面更新`);
          }
        }

        // writer 不可用 → 回退 Playwright 界面更新（登录影视 Web UI → 进媒体库 → 上传封面）
        if (!applied && cfg.mediaUser && cfg.mediaPass) {
          try {
            // 封面先落盘（uiupdater 需要文件路径供 filechooser 上传）
            const coverFile = path.join(os.tmpdir(), `media-cover-${Date.now()}-${sanitize(lib.name)}.${enc.ext}`);
            fs.writeFileSync(coverFile, enc.buffer);
            const upd = await uiUpdater.updateLibraryCover({
              username: cfg.mediaUser,
              password: cfg.mediaPass,
              libraryName: lib.name,
              imagePath: coverFile,
              baseUrl: cfg.mediaWebUrl || "http://localhost:8005",
              headless: true,
              _lastCoverSrc: lastCoverSrcs[lib.name] || "",
            });
            lastCoverSrcs[lib.name] = upd.coverSrc || lastCoverSrcs[lib.name];
            fs.rmSync(coverFile, { force: true });
            result.updates++;
            result.details.push(`已通过影视界面更新: ${lib.name}${upd.coverSrc ? " (" + upd.coverSrc.slice(0, 60) + ")" : ""}`);
            log(`🖥 已模拟真人操作更新影视封面: ${lib.name}`);
          } catch (e) {
            result.errors.push(`界面更新失败 ${lib.name}: ${e.message}`);
            log(`❌ 界面更新失败 ${lib.name}: ${e.message}`);
          }
        } else if (!applied) {
          result.errors.push(`${lib.name} 未更新（writer 不可用且未配置影视账号）`);
          log(`⚠️ ${lib.name} 未更新（writer 不可用且未配置影视账号）`);
        }

        // 备份输出（可选，供预览/审计）
        const bannerPath = await saveBanner(cfg, lib, enc);
        result.details.push(`输出: ${lib.name} -> ${bannerPath}`);
      } catch (e) {
        result.errors.push(`媒体库封面生成失败 ${lib.name}: ${e.message}`);
        log(`❌ 媒体库封面生成失败 ${lib.name}: ${e.message}`);
      }
    }
    result.finished = new Date().toISOString();
    log(`🏁 全量更新完成：${result.banners} 张封面 / ${result.updates} 次界面更新 / ${result.errors.length} 错误`);
  } catch (e) {
    result.errors.push(`主流程异常: ${e.message}`);
    log(`❌ 主流程异常: ${e.message}`);
  } finally {
    state.running = false;
    state.lastRun = new Date().toISOString();
    state.lastResult = result;
    try {
      history.add(result);
    } catch (e) {
      log(`⚠️ 历史记录写入失败: ${e.message}`);
    }
  }
  return { ok: true, data: result };
}

function sanitize(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, "_").trim() || "untitled";
}

/** 保存媒体库横幅：优先 outputDir（用户自选目录），否则 metaDir/covers；使用已编码的 buffer 与格式 */
async function saveBanner(cfg, lib, enc) {
  const ext = (enc && enc.ext) || covergen.normalizeFormat(cfg.outputFormat || "png");
  const buf = enc && enc.buffer;
  const base = sanitize(lib.name);
  const candidates = [];
  if (cfg.outputDir) {
    candidates.push(path.join(cfg.outputDir, base));
  }
  if (cfg.metaDir) {
    candidates.push(path.join(cfg.metaDir, "covers", base));
  }
  if (candidates.length === 0) {
    candidates.push(path.join(configMod.dataDir(), "covers", base));
  }
  let lastErr = null;
  for (const p of candidates) {
    try {
      const outPath = p.replace(/\.(png|jpe?g|gif|webp)$/i, "") + "." + ext;
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, buf);
      return outPath;
    } catch (e) {
      lastErr = e;
      log(`⚠️ 写入失败 ${p}: ${e.message}`);
    }
  }
  throw new Error(`所有输出位置都不可写: ${lastErr && lastErr.message}`);
}

// ============ 定时任务 ============
function setupCron(cfg) {
  try {
    cron.getTasks().forEach((t) => t.stop());
  } catch (e) {
    log(`⚠️ 清理旧定时任务失败: ${e.message}`);
  }
  if (!cfg.enabled || !cfg.cron) return;
  if (!cron.validate(cfg.cron)) {
    log(`⚠️ 无效 cron 表达式: ${cfg.cron}`);
    return;
  }
  cron.schedule(cfg.cron, () => {
    runUpdate("scheduled");
  });
  log(`✅ 定时任务已启动: ${cfg.cron}`);
}

// ============ 媒体入库监听 ============
function setupWatcher(cfg) {
  try {
    const r = watcher.start(
      cfg,
      () => configMod.loadConfig().mediaDirs || [],
      (added) => {
        const names = added.map((a) => a.name).slice(0, 5).join("、");
        log(`🆕 检测到新媒体入库（${added.length} 条：${names}${added.length > 5 ? "…" : ""}），自动更新封面`);
        runUpdate("watch");
      }
    );
    if (r.running) {
      log(`👀 入库监听已启动：每 ${Math.round(r.intervalSec / 60)} 分钟检查一次`);
    } else {
      log("👀 入库监听未开启");
    }
  } catch (e) {
    log(`⚠️ 入库监听启动失败: ${e.message}`);
  }
}

// ============ API ============
// 配置
app.get(["/api/config", `${GATEWAY_PREFIX}/api/config`], api(async (req) => {
  const cfg = configMod.loadConfig();
  const user = getGatewayUser(req);
  // 不下发影视密码：只告知「是否已设置」，前端留空表示保持不变
  const { mediaPass, ...safe } = cfg;
  return { cfg: { ...safe, mediaPass: "", mediaPassSet: !!mediaPass }, user };
}));

app.post(["/api/config", `${GATEWAY_PREFIX}/api/config`], api(async (req) => {
  const cfg = configMod.loadConfig();
  const patch = req.body || {};
  const next = { ...cfg, ...patch };
  // mediaPass 未出现（undefined）→ 沿用原密码；显式传 "" 表示清除
  if (patch.mediaPass === undefined) next.mediaPass = cfg.mediaPass;
  // 校验 cron
  if (next.cron && !cron.validate(next.cron)) {
    throw new Error(`无效的定时表达式: ${next.cron}`);
  }
  // 媒体库目录必须是数组
  if (next.mediaDirs && !Array.isArray(next.mediaDirs)) {
    throw new Error("mediaDirs 必须是数组");
  }
  configMod.saveConfig(next);
  setupCron(next);
  setupWatcher(next);
  log("💾 配置已保存并生效");
  return { saved: true };
}));

// 扫描预览
app.post(["/api/scan", `${GATEWAY_PREFIX}/api/scan`], api(async (req) => {
  const cfg = configMod.loadConfig();
  const dirs = req.body?.mediaDirs || cfg.mediaDirs || [];
  const libs = [];
  for (const d of dirs.filter(Boolean)) {
    const lib = scanner.scanLibrary(d);
    if (lib) {
      libs.push({
        name: lib.name,
        path: lib.path,
        itemCount: lib.items.length,
        posterCount: lib.items.filter((i) => i.posterPath).length,
        items: lib.items.slice(0, 8).map((i) => ({
          title: i.title,
          poster: i.posterPath ? path.basename(i.posterPath) : null,
        })),
      });
    }
  }
  return { libraries: libs };
}));

// 查询影视媒体库列表（通过 Playwright 界面登录）
app.get(["/api/mediadbs", `${GATEWAY_PREFIX}/api/mediadbs`], api(async () => {
  const cfg = configMod.loadConfig();
  if (!cfg.mediaUser || !cfg.mediaPass) {
    return { databases: [], needAuth: true, error: "请先填写影视账号和密码" };
  }
  try {
    const libs = await uiUpdater.listLibraries({
      username: cfg.mediaUser,
      password: cfg.mediaPass,
      baseUrl: cfg.mediaWebUrl || "http://localhost:8005",
      headless: true,
    });
    return {
      databases: libs,
      baseUrl: cfg.mediaWebUrl || "http://localhost:8005",
      user: cfg.mediaUser,
    };
  } catch (e) {
    return { databases: [], error: e.message };
  }
}));

// 测试影视账号连接（界面登录 + 自动扫描媒体库路径）
app.post(["/api/testauth", `${GATEWAY_PREFIX}/api/testauth`], api(async (req) => {
  const cfg = configMod.loadConfig();
  const user = (req.body && req.body.mediaUser) || cfg.mediaUser;
  const pass = (req.body && req.body.mediaPass) || cfg.mediaPass;
  const base = (req.body && req.body.apiBase) || cfg.mediaWebUrl || "http://localhost:8005";
  if (!user || !pass) throw new Error("请填写影视账号和密码");
  const libs = await uiUpdater.listLibraries({
    username: user,
    password: pass,
    baseUrl: base,
    headless: true,
  });
  return {
    user,
    baseUrl: base,
    libraries: libs.map((l) => l.name),
    libraryPaths: libs.map((l) => l.path).filter(Boolean),
    ok: true,
  };
}));

// 立即更新
app.post(["/api/run", `${GATEWAY_PREFIX}/api/run`], api(async () => {
  if (state.running) throw new Error("已有任务在运行，请稍后");
  // 异步执行，先返回
  setTimeout(() => runUpdate("manual"), 50);
  return { started: true };
}));

// 状态
app.get(["/api/status", `${GATEWAY_PREFIX}/api/status`], api(async () => {
  return {
    running: state.running,
    lastRun: state.lastRun,
    lastResult: state.lastResult,
    log: state.log.slice(-60),
    watcher: watcher.status(),
    env: {
      appdest: process.env.TRIM_APPDEST || null,
      pkgetc: process.env.TRIM_PKGETC || null,
      pkgvar: process.env.TRIM_PKGVAR || null,
    },
  };
}));

// 历史记录（已完成任务的结果快照）
app.get(["/api/history", `${GATEWAY_PREFIX}/api/history`], api(async (req) => {
  const limit = req.query && req.query.limit;
  const items = history.list(limit);
  const total = history.list(50).length;
  const updated = items.reduce((s, e) => s + (e.updates || 0), 0);
  const failed = items.reduce((s, e) => s + (e.errorCount > 0 ? 1 : 0), 0);
  return { items, total, updated, failed };
}));

app.post(["/api/history/clear", `${GATEWAY_PREFIX}/api/history/clear`], api(async () => {
  history.clear();
  log("🧹 历史记录已清空");
  return { cleared: true };
}));

// ============ 启动 ============
/**
 * 解析网关 Socket 路径：
 * 1. 显式 SOCKET_PATH（调试用）
 * 2. 飞牛模式：{TRIM_APPDEST}/app.sock（统一网关 gatewaySocket 声明为 app.sock，位于 target 目录）
 * 3. 都没有 → 本地开发模式，用 PORT 监听 TCP
 */
function resolveSocketPath() {
  if (process.env.SOCKET_PATH) return process.env.SOCKET_PATH;
  if (process.env.TRIM_APPDEST) return path.join(process.env.TRIM_APPDEST, "app.sock");
  return null;
}

function listen(callback) {
  const sock = resolveSocketPath();
  if (sock) {
    if (fs.existsSync(sock)) fs.unlinkSync(sock);
    const server = http.createServer(app);
    server.listen(sock, () => {
      fs.chmodSync(sock, 0o777);
      log(`✅ 服务已启动（Unix Socket: ${sock}）`);
      callback && callback();
    });
    server.on("error", (e) => {
      log(`❌ Socket 监听失败: ${e.message}`);
      process.exit(1);
    });
  } else {
    const server = app.listen(PORT, () => {
      log(`✅ 服务已启动（开发模式: http://localhost:${PORT}${GATEWAY_PREFIX}/）`);
      callback && callback();
    });
  }
}

function main() {
  const cfg = configMod.loadConfig();
  setupCron(cfg);
  setupWatcher(cfg);
  listen(() => {
    // 安装后首次启动立即跑一次（updateNow 开关）
    if (cfg.updateNow) {
      log("🚀 检测到 updateNow，立即执行一次全量更新");
      const next = { ...cfg, updateNow: false };
      configMod.saveConfig(next);
      runUpdate("first-run");
    }
  });
}

main();
