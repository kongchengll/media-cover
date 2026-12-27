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
const offline = process.argv.includes("--offline");

// 套件版本和 fnOS 兼容基线独立维护，防止发版时误改系统要求。
const manifest = fs.readFileSync(path.join(packDir, "manifest"), "utf8");
const appVersion = require("../backend/package.json").version;
const html = fs.readFileSync(path.join(frontendDir,'index.html'),'utf8');
if (!html.includes(`src="js/app.js?v=${appVersion}"`)) throw new Error('前端版本与服务版本不一致');
if (manifest.match(/^version\s*=\s*(\S+)/m)?.[1] !== appVersion) {
  throw new Error("套件版本与 backend/package.json 不一致");
}
if (manifest.match(/^os_min_version\s*=\s*(\S+)/m)?.[1] !== "1.2.0") {
  throw new Error("最低 fnOS 版本不符合 1.2.0 兼容基线，请先确认兼容性");
}

function run(command, cwd = process.cwd()) {
  console.log(`\n> ${command}  (in ${cwd})`);
  execSync(command, { stdio: "inherit", cwd });
}

/**
 * 清空目录内容（可保留指定子项）。
 * 保留 node_modules：避免每次构建都删除上千个依赖文件（慢且易触发删除保护），
 * 依赖版本由后面的 npm install 对齐。
 */
function emptyDir(dir, keep = []) {
  if (![path.join(backendDir,"public"),packServerDir].includes(dir)) throw new Error("非构建目录");
  if (fs.existsSync(dir)) {
    const real = fs.realpathSync(dir);
    if (path.relative(fs.realpathSync(root), real) !== path.relative(root,dir)) throw new Error("构建目录指向其他位置");
    for (const name of fs.readdirSync(dir)) {
      if (keep.includes(name)) continue;
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }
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
  if (path.dirname(src) === path.join(backendDir, 'fonts')) {
    return ['NotoSansSC-Bold.otf', 'NotoSerifSC-Regular.otf', 'OFL.txt'].includes(name);
  }
  if (name.startsWith('.') || name.endsWith('.log') || name === 'history.json') return false;
  if (name === "node_modules") return false; // 依赖由 npm install 生成
  if (name === "data" || name === "config" || name.endsWith(".tmp")) return false;
  // 本地开发用的配置文件不随包分发（运行期读 TRIM_PKGETC）
  if (name === "config.json" && src.includes(path.join("lib", "config"))) return false;
  return true;
}

// 1. frontend → backend/public
console.log("== Step 1: copy frontend -> backend/public ==");
emptyDir(path.join(backendDir, "public"));
copyDir(frontendDir, path.join(backendDir, "public"));

// 2. backend → media-cover/app/server
console.log("== Step 2: copy backend -> media-cover/app/server ==");
emptyDir(packServerDir, ["node_modules"]);
copyDir(backendDir, packServerDir, copyFilter);

// 3. npm install production deps
//    默认强制 linux 平台（sharp 有 linux prebuilt binary；Windows 本地调试时设 FORCE_LINUX=0）
console.log("== Step 3: npm install (production) ==");
if (offline) {
  // 仅复用已有的 Linux 依赖；缺少原生模块时不要误发 Windows 包。
  const modules = path.join(packServerDir, "node_modules");
  const lock = JSON.parse(fs.readFileSync(path.join(backendDir,"package-lock.json"),"utf8"));
  for (const dep of [...Object.keys(lock.packages[""].dependencies),"@img/sharp-linux-x64","@img/sharp-libvips-linux-x64"]) {
    const installed = JSON.parse(fs.readFileSync(path.join(modules,dep,"package.json"),"utf8"));
    if (installed.version !== lock.packages[`node_modules/${dep}`]?.version) throw new Error(`缓存依赖版本不匹配: ${dep}`);
  }
  const native = path.join(modules, '@img/sharp-linux-x64/lib');
  const version = lock.packages['node_modules/@img/sharp-linux-x64'].version;
  fs.accessSync(path.join(native, `sharp-linux-x64-${version}.node`));
} else if (FORCE_LINUX) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  run(`${npmCmd} ci --omit=dev --no-audit --no-fund --os=linux --cpu=x64 --libc=glibc`, packServerDir);
} else {
  run("npm install --omit=dev --no-audit --no-fund", packServerDir);
}
// 注意：Playwright Chromium 浏览器不在 Windows 构建机预下载（会得到 win 版二进制），
// 套件安装阶段不联网，首次使用网页登录时由管理员选择是否下载浏览器。

fs.mkdirSync(path.join(packDir, "wizard"), {recursive:true});
// 4. fnpack build
console.log("== Step 4: fnpack build ==");
run(`${JSON.stringify(FNPACK)} build --directory ${JSON.stringify(packDir)}`, root);

console.log("\nBuild finished: media-cover.fpk");
