/**
 * 配置管理
 * 飞牛模式：TRIM_PKGETC/config.json（/var/apps/media-cover/etc）
 * 本地模式：<root>/config/config.json
 */
const fs = require("fs");
const path = require("path");

const {repairLegacyGroups} = require('./library-paths');
const ROOT = __dirname;
const DEFAULT_CONFIG = {
  enabled: false,
  watchEnabled: false,
  watchIntervalMin: 3,
  watchCooldownMin: 10,
  autoWrite: false,
  libraryOptions: {},
  mediaNames: {},
  mediaSources: {},
  mediaWebUrl: "http://localhost:8005",
  cron: "0 1 * * *",
  mediaDirs: [],
  metaDir: "",
  outputDir: "",
  // 导出图片格式：png / jpg / gif（gif 为动态封面）
  outputFormat: "png",
  style: "petals",
  // 封面背景：blur=媒体封面高斯模糊（默认） / solid=纯色渐变
  background: "blur",
  titleConfig: {},
  fonts: {
    zh: "NotoSansSC-Bold.otf",
    en: "NotoSansSC-Bold.otf",
  },
  // 影视账号（Jellyfin 兼容 API 登录用）
  mediaUser: "",
  mediaPass: "",
  apiBase: "http://localhost:8096",
  updateNow: false,
};

function configDir() {
  if (process.env.TRIM_PKGETC) return process.env.TRIM_PKGETC;
  return path.join(ROOT, "config");
}

function dataDir() {
  if (process.env.TRIM_PKGVAR) return process.env.TRIM_PKGVAR;
  return path.join(ROOT, "data");
}

function configPath() {
  return path.join(configDir(), "config.json");
}

function loadConfig(changes) {
  try {
    if (fs.existsSync(configPath())) {
      const raw = JSON.parse(fs.readFileSync(configPath(), "utf8"));
      const cfg = { ...DEFAULT_CONFIG, ...raw };
      delete cfg.animated; // 忽略早期测试包保存的旧开关。
      // 只在内存中修正。用户保存设置时再原子写入配置文件。
      try { return repairLegacyGroups(cfg,changes); }
      catch (err) { console.error('[config] 保留原目录配置',err.message);return cfg; }
    }
  } catch (e) {
    console.error("[config] 读取配置失败，使用默认配置", e.message);
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(cfg) {
  const dir = configDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = configPath() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), {mode:0o600});
  fs.renameSync(tmp, configPath());
  return cfg;
}

module.exports = { loadConfig, saveConfig, configDir, dataDir, DEFAULT_CONFIG };
