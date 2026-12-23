/**
 * 构建脚本 - 影视封面套件
 *
 * 流程：
 * 1. 将 frontend/ 静态资源拷贝到 backend/public/
 * 2. 将 backend/（含 public、lib、fonts、server.js、package.json）拷贝到 media-cover/app/server/
 * 3. 在 server 目录执行 npm install --omit=dev（注意：为飞牛 Linux 打包时需指定 linux 平台 sharp，
 *    本地 Windows 调试时用默认平台安装即可；构建产物以打包目录内的 node_modules 为准）
 * 4. 调用 fnpack build --directory media-cover 打包 .fpk
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
const frontendDir = path.join(root, "frontend");
const backendDir = path.join(root, "backend");
const packDir = path.join(root, "media-cover");
const packServerDir = path.join(packDir, "app", "server");
const toolsDir = path.join(root, "tools");

// fnpack 优先使用本地 tools/fnpack.exe，其次 PATH
const FNPACK = fs.existsSync(path.join(toolsDir, process.platform === "win32" ? "fnpack.exe" : "fnpack"))
  ? path.join(toolsDir, process.platform === "win32" ? "fnpack.exe" : "fnpack")
  : "fnpack";

// 是否强制安装 linux 平台依赖（默认开启：产物跑在飞牛 Linux 上）
const FORCE_LINUX = process.env.FORCE_LINUX !== "0";

function run(command, cwd = process.cwd()) {
  console.log(`\n> ${command}  (in ${cwd})`);
  execSync(command, { stdio: "inherit", cwd });
}

function emptyDir(dir) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

/** 递归拷贝目录（不用 fs.cpSync，规避 Node 24 Windows 中文路径崩溃 bug） */
function copyDir(src, dst, filter) {
  fs.mkdirSync(dst, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (filter && filter(srcPath) === false) continue;
    if (entry.isDirectory()) {
      copyDir(srcPath, dstPath, filter);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function copyFilter(src) {
  const name = path.basename(src);
  if (name === "node_modules") return false; // 依赖由 npm install 生成
  if (name === "data") return false;         // 运行期产物
  // 本地调试配置不打进包：设备上配置在 TRIM_PKGETC，缺省时回退代码内默认值
  if (name === "config.json" && path.basename(path.dirname(src)) === "config") return false;
  return true;
}

// 1. frontend → backend/public
console.log("== Step 1: copy frontend -> backend/public ==");
emptyDir(path.join(backendDir, "public"));
copyDir(frontendDir, path.join(backendDir, "public"));

// 2. backend → media-cover/app/server
console.log("== Step 2: copy backend -> media-cover/app/server ==");
emptyDir(packServerDir);
copyDir(backendDir, packServerDir, copyFilter);

// 3. npm install production deps
//    默认强制 linux 平台（sharp 有 linux prebuilt binary；Windows 本地调试时设 FORCE_LINUX=0）
console.log("== Step 3: npm install (production) ==");
if (FORCE_LINUX) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  run(`${npmCmd} install --omit=dev --no-audit --no-fund --os=linux --cpu=x64`, packServerDir);
} else {
  run("npm install --omit=dev --no-audit --no-fund", packServerDir);
}
// 注意：Playwright Chromium 浏览器不在 Windows 构建机预下载（会得到 win 版二进制），
// 由飞牛 install_callback 在设备上安装时自动下载 Linux 版 chromium。

// 4. fnpack build
console.log("== Step 4: fnpack build ==");
run(`${JSON.stringify(FNPACK)} build --directory ${JSON.stringify(packDir)}`, root);

console.log("\n✅ Build finished. .fpk file should be at project root (media-cover-*.fpk).");
