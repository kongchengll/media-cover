/**
 * 配置管理
 * 飞牛模式：TRIM_PKGETC/config.json（/var/apps/media-cover/etc）
 * 本地模式：<root>/config/config.json
 */
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const DEFAULT_CONFIG = {
  enabled: true,
  cron: "0 1 * * *",
  mediaDirs: [],
  metaDir: "",
  outputDir: "",
  // 导出图片格式：png / jpg / gif（gif 为动态封面）
  outputFormat: "png",
  style: "cards",
  titleConfig: {},
  // 媒体入库监听（轮询）：开启后检测到新增影片/剧集自动更新封面
  watchEnabled: false,
  watchIntervalMin: 3,
  watchCooldownMin: 10,
  fonts: {
    zh: "chaohei.ttf",
    en: "chaohei.ttf",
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

function loadConfig() {
  try {
    if (fs.existsSync(configPath())) {
      const raw = JSON.parse(fs.readFileSync(configPath(), "utf8"));
      return { ...DEFAULT_CONFIG, ...raw };
    }
  } catch (e) {
    console.error("[config] 读取配置失败，使用默认配置", e.message);
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(cfg) {
  const dir = configDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), "utf8");
  return cfg;
}

module.exports = { loadConfig, saveConfig, configDir, dataDir, DEFAULT_CONFIG };
