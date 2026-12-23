/**
 * 端到端测试 - 影视封面套件（封面生成 + 输出落盘）
 *
 * 场景：
 * 1. 准备测试素材（test-data 不存在时用合成海报自动生成）
 * 2. 启动后端服务（本地模式 PORT=5170）
 * 3. 保存配置：媒体库指向 test-data/电影 + test-data/电视剧（不配影视账号，跳过界面更新）
 * 4. 扫描预览：应识别出 2 个媒体库
 * 5. 触发全量更新：生成 2 张封面（1920x1080）并输出到输出目录
 * 6. 断言：2 张封面 PNG 已落盘
 * 7. 退出并清理
 *
 * 说明：写入影视（直写 sqlite / Playwright 界面）需连真实飞牛影视，不在本地测试范围。
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { createRequire } = require("module");

const MAIN_PORT = 5170;
const BASE = path.join(__dirname, "..");
const TEST_DATA = path.join(BASE, "test-data");
const OUT_DIR = path.join(BASE, "backend", "data", "covers");
const API_ROOT = "/app/media-cover/api";
const backendRequire = createRequire(path.join(BASE, "backend", "package.json"));
const sharp = backendRequire("sharp");

let serverProc = null;

/** test-data 缺失时生成合成海报素材（渐变底 + 片名） */
async function ensureTestData() {
  const libs = [
    { name: "电影", titles: ["星海之外", "长夜将尽"], colors: ["#1f3b73", "#5a1f2b"] },
    { name: "电视剧", titles: ["雾港", "回声"], colors: ["#1d4038", "#0f3f4a"] },
  ];
  let generated = 0;
  for (const lib of libs) {
    for (let i = 0; i < lib.titles.length; i++) {
      const title = lib.titles[i];
      const dir = path.join(TEST_DATA, lib.name, title);
      fs.mkdirSync(dir, { recursive: true });
      const mkv = path.join(dir, `${title}.mkv`);
      if (!fs.existsSync(mkv)) fs.writeFileSync(mkv, "");
      const poster = path.join(dir, "poster.png");
      if (fs.existsSync(poster)) continue;
      const c1 = lib.colors[i % lib.colors.length];
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900">
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="#111827"/>
        </linearGradient></defs>
        <rect width="600" height="900" fill="url(#g)"/>
        <text x="300" y="470" font-size="64" fill="#ffffff" font-family="sans-serif" text-anchor="middle">${title}</text>
      </svg>`;
      fs.writeFileSync(poster, await sharp(Buffer.from(svg)).png().toBuffer());
      generated++;
    }
  }
  if (generated) console.log(`   已生成合成测试素材: ${TEST_DATA} (${generated} 张海报)`);
}

function startServer() {
  const child = spawn(process.execPath, [path.join(BASE, "backend", "server.js")], {
    env: { ...process.env, PORT: String(MAIN_PORT), GATEWAY_PREFIX: "/app/media-cover" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
  child.stderr.on("data", (d) => process.stdout.write(`[server-err] ${d}`));
  return child;
}

async function api(method, urlPath, body) {
  const res = await fetch(`http://localhost:${MAIN_PORT}${API_ROOT}${urlPath}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!data.ok) throw new Error(JSON.stringify(data));
  return data.data;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitStatus(predicate, timeoutMs = 40000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const st = await api("GET", "/status");
    if (predicate(st)) return st;
    await sleep(800);
  }
  throw new Error("等待状态超时");
}

async function main() {
  // 清理旧产物
  if (fs.existsSync(OUT_DIR)) fs.rmSync(OUT_DIR, { recursive: true, force: true });

  // 0. 准备素材（仓库不附带测试图片，缺失时自动合成）
  console.log("\n== 0. 准备测试素材 ==");
  await ensureTestData();

  serverProc = startServer();
  await sleep(1500);

  try {
    // 1. 保存配置（不配影视账号，仅测试封面生成）
    console.log("\n== 1. 保存配置 ==");
    await api("POST", "/config", {
      mediaDirs: [path.join(TEST_DATA, "电影"), path.join(TEST_DATA, "电视剧")],
      mediaUser: "",
      mediaPass: "",
      outputDir: OUT_DIR,
      style: "cards",
      cron: "0 1 * * *",
      enabled: false,
      titleConfig: { "电影": ["电影", "MOVIE"], "电视剧": ["电视剧", "TV"] },
    });
    console.log("✅ 配置已保存");

    // 2. 扫描预览
    console.log("\n== 2. 扫描预览 ==");
    const scan = await api("POST", "/scan", {});
    console.log("   识别媒体库:", scan.libraries.map((l) => l.name).join(" | "));
    if (scan.libraries.length !== 2) throw new Error("应识别 2 个媒体库");
    console.log("✅ 扫描识别正确");

    // 3. 触发更新
    console.log("\n== 3. 触发全量更新（封面生成） ==");
    await api("POST", "/run", {});
    const st = await waitStatus((s) => s.lastResult && s.lastResult.finished);
    const r = st.lastResult;
    console.log(`   封面: ${r.banners} / 错误: ${r.errors.length}`);
    if (r.banners < 2) throw new Error("封面生成数不足: " + r.banners);
    if (r.errors.some((e) => e.includes("生成失败"))) {
      throw new Error("封面生成错误: " + r.errors.join(" | "));
    }
    // 跳过界面更新的错误是预期的（未配账号）
    const uiErrors = r.errors.filter((e) => !e.includes("未配置影视账号"));
    if (uiErrors.length > 0) {
      throw new Error("非预期错误: " + uiErrors.join(" | "));
    }
    console.log("✅ 封面生成成功");

    // 4. 验证产物落盘
    console.log("\n== 4. 验证产物文件 ==");
    for (const name of ["电影.png", "电视剧.png"]) {
      const p = path.join(OUT_DIR, name);
      if (!fs.existsSync(p)) throw new Error("封面缺失: " + p);
      const kb = (fs.statSync(p).size / 1024).toFixed(0);
      console.log(`   ✅ 媒体库封面 ${name} (${kb}KB)`);
    }

    console.log("\n🎉 端到端测试 v3 全部通过！");
  } catch (e) {
    console.error("\n❌ 测试失败:", e.message);
    process.exitCode = 1;
  } finally {
    if (serverProc) serverProc.kill();
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
}

main();
