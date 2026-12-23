# 影视封面套件（media-cover）

为**飞牛 fnOS 影视（trim.media）**自动生成并写入媒体库封面图的应用，打包为 `.fpk`。
支持 6 种 1920×1080 封面风格、定时更新、媒体入库自动更新，以及运行历史记录。

![界面预览](docs/screenshot.png)

**下载成品**：到 [Releases](https://github.com/kongchengll/media-cover/releases) 下载 `media-cover-*.fpk` 直接安装。

> 第三方社区应用，与飞牛官方无关。影视版本更新后若数据库结构或目录变化，可能需要适配。

## 功能

1. **六种媒体库封面风格**（1920×1080）
   - 海报叠放 `cards`：渐变纯色底 + 左侧大标题 + 右侧扇形叠放海报
   - 全屏海报 `backdrop`：影片剧照铺满全屏 + 左侧暗色渐变 + 标题
   - 海报墙 `grid`：柔和底色 + 左侧标题 + 右侧斜向海报网格墙
   - 居中标题 `center`：渐变纯色底 + 居中大标题与英文副标题
   - 左右分栏 `split`：左侧主题色块承载标题 + 右侧主视觉满幅
   - 胶片长条 `film`：暗色底 + 倾斜胶片带内嵌海报 + 左上标题
   - 影片海报按入库时间从近到远选取；支持 PNG / JPG / 动态 GIF 输出
2. **写入影视媒体库封面**
   - 首选**直写**：写入 `trim.media/img/{xx}/{yy}/`，更新 `trimmedia.db` 中媒体库条目的
     `posters` 字段，并清理缩略图缓存，媒体库墙立即生效
   - 兜底**界面操作**：直写不可用时，用 Playwright 无头浏览器登录影视 Web UI，
     模拟「右键媒体库卡片 → 编辑封面 → 自定义 → 上传 → 确定」
3. **每天定时更新**：自定义更新时间（默认 01:00）
4. **入库自动更新**：按间隔扫描媒体库根目录，发现新增影片/剧集即自动更新；带冷却时间
5. **手动一键更新**：点击「立即更新封面」后弹出 10 秒倒计时，确认封面在影视端生效
6. **运行历史记录**：时间 / 触发方式 / 封面数 / 已更新 / 错误 / 耗时，保留最近 50 次，可清空

## 安装

1. 在飞牛 fnOS 应用中心 → 手动安装，选择 `media-cover.fpk`
2. 安装完成后打开「影视封面套件」
3. 配置：
   - **影视网页地址**：默认 `http://localhost:8005`
   - **影视账号 / 密码**：影视应用的管理员账号或 NAS 管理员账号（需管理员权限）
   - 点「登录并自动扫描媒体库」：自动登录影视并读取媒体库目录
   - 选择封面风格、输出格式（PNG / JPG / 动态 GIF）、另存目录（可选）
4. 点「立即更新封面」生成并写入

> 安装时 `install_callback` 会尝试下载 Playwright Chromium（约 100 MB，需外网）。
> 下载失败不影响使用——直写路径不依赖浏览器；需要界面兜底时可 SSH 执行
> `npx playwright install chromium --with-deps` 补装。

## 工作原理

- 飞牛影视基于 Jellyfin 改版，公开 API 不完整，因此采用「直写元数据 + 浏览器兜底」两条路径
- **直写**：
  1. 用 `sharp` 合成封面，落到 `/{vol}/@appmeta/trim.media/img/{xx}/{yy}/upload_poster_<md5>_<内容指纹>.<ext>`
  2. 用 python3（内置 sqlite3）更新 `trimmedia.db` 中该媒体库条目的 `posters` 字段
     （存相对 img 目录的 `/{xx}/{yy}/{file}`，不带 `img/` 前缀）
  3. 清理 `trim.media/cache/img` 下对应缩略图缓存
  4. 文件名带内容指纹，换风格后 URL 变化，避免客户端命中旧缓存
- **兜底**：直写失败且配置了账号时，用 Playwright 打开影视网页完成「编辑封面 → 上传 → 确定」
- 依赖 `sharp`（图像合成）与 `gifenc`（动态 GIF）

## 入库监听说明

- 采用**轮询快照比对**（`backend/lib/watcher.js`），不使用 inotify：媒体库常挂在 SMB/NFS
  或 `@appmeta` 下，`fs.watch` 在部分挂载不可靠；轮询对本地盘与网络盘行为一致
- 只扫描媒体库根目录的**一级条目**（子目录 = 影片/剧集，或根目录下的视频文件），
  单次开销很小；子目录 mtime 变化（新增一集）也会触发
- 首次扫描只建立基线，不会立刻执行；触发后进入冷却（默认 10 分钟），批量拷贝不会反复执行
- 间隔可选 1 / 3 / 5 / 10 / 30 分钟；对硬盘休眠敏感的场景建议 10 分钟以上

## 目录结构

```
media-cover/                  # 应用包（fnpack 打包输入）
  manifest                    # 应用清单（依赖 nodejs_v22）
  config/privilege            # 运行身份（root，需读写影视数据与调用浏览器）
  config/resource             # 共享目录 media-cover/covers
  cmd/                        # 生命周期脚本 main / install / upgrade / config ...
  app/ui/config               # 统一网关入口 /app/media-cover + app.sock
  app/server/                 # 构建产物（不提交）：Node 服务 + 依赖 + 字体 + WebUI
backend/                      # 后端源码（Express）
  server.js                   # 路由、调度、主流程
  lib/
    config.js                 # 配置读写（TRIM_PKGETC / TRIM_PKGVAR）
    scanner.js                # 媒体库扫描、海报识别
    covergen.js               # 六种风格封面生成 + 编码（png/jpg/gif）
    writer.js                 # 直写 trimmedia.db + img + 清缓存
    fonts.js                  # 字体注册（fontconfig 配置 + 读取字体族名）
    uiupdater.js              # Playwright 界面兜底
    history.js                # 运行历史持久化
    watcher.js                # 入库监听（轮询快照）
    apiclient.js              # Jellyfin 兼容 API 客户端（历史遗留，当前未引用）
  fonts/                      # 自带字体 Noto Sans SC（OFL，见「字体」）
frontend/                     # WebUI（原生 HTML/CSS/JS）
  images/styles/*.png         # 六种风格样片
scripts/
  build.js                    # 构建 + fnpack 打包
  gen-style-samples.js        # 生成风格样片（内置合成海报）
  test-e2e.js                 # 端到端测试
docs/screenshot.png           # 界面截图
```

## 本地开发

```bash
cd backend
npm install
cp lib/config/config.example.json lib/config/config.json   # 可选
node server.js            # 默认监听 5170：http://localhost:5170/
```

- 未设置 `TRIM_APPDEST` 时以本地 TCP 模式运行（`PORT`，默认 5170）；
  在 fnOS 上则监听 `${TRIM_APPDEST}/app.sock` 供统一网关转发
- 前端源码在 `frontend/`；未构建时服务自动回退读取该目录。构建后静态文件在 `backend/public/`，
  若已存在会优先使用，改完前端记得同步：`rm -rf backend/public && cp -r frontend backend/public`（或直接 `node scripts/build.js`）
- 配置：本地读取 `backend/lib/config/config.json`；飞牛上为 `${TRIM_PKGETC}/config.json`
- 历史记录：本地 `backend/lib/data/history.json`；飞牛上为 `${TRIM_PKGVAR}/history.json`

## 字体

仓库自带**思源黑体 / Noto Sans SC Bold**（`backend/fonts/NotoSansSC-Bold.otf`，SIL Open Font License 1.1，
许可证见 `backend/fonts/OFL.txt`），构建时随包分发，开箱即用。

替换字体：

- 把自己的字体放到 `backend/fonts/`，命名 `chaohei.ttf` / `chaohei.otf` 会优先使用；
  否则回退到 `NotoSansSC-Bold.otf`，再回退到目录中按文件名排序的第一个 `.ttf/.otf`
- 若放入商业字体请勿提交到仓库（`.gitignore` 已忽略 `chaohei.*` / `yasong.ttf`）

## 构建

```bash
node scripts/build.js
# 产物：media-cover.fpk（项目根目录）
```

前置条件：

- Node.js ≥ 20.9（开发使用 v22；sharp 0.35 的要求）
- `fnpack`（v1.2.x）在 PATH 中，或放到 `tools/fnpack.exe`（本地可执行文件不提交）
- 已安装 `backend/node_modules`（`cd backend && npm install`）

说明：

- 构建脚本执行 `npm install --os=linux --cpu=x64` 安装 Linux 版依赖（sharp 等含原生模块）
- Chromium 不预打进包（Windows 构建机只能下到 win 版），由安装时 `install_callback` 下载
- 构建流程：拷贝 `frontend/` → `backend/public/` → 拷贝 `backend/` → `media-cover/app/server/` → 装依赖 → `fnpack build`

## 测试

```bash
node scripts/test-e2e.js
```

覆盖：启动服务 → 自动生成测试素材（`test-data/`，不存在时合成海报）→ 保存配置 → 扫描媒体库 →
生成封面 → 校验产物落盘。

不覆盖：真实飞牛影视的写入链路（直写 sqlite / Playwright 界面），需在 fnOS 真机验证。

样片生成：

```bash
node scripts/gen-style-samples.js
# 重新生成 frontend/images/styles/*.png（640×360）
```

## 安全说明

- 应用以 `root` 运行：需要读写影视元数据（`/vol*/@appmeta/trim.media`）与调用系统 python3；
  若只想用界面兜底，可自行改 `media-cover/config/privilege` 的 `run-as`
- 影视密码保存在 `${TRIM_PKGETC}/config.json`（仅本机可读）；`GET /api/config` 不回传密码，
  只返回 `mediaPassSet` 标记，界面留空表示保持不变
- 应用入口挂在 fnOS 统一网关下，由系统鉴权；不建议把服务端口直接暴露到公网

## 已知限制

- 仅支持 x86 架构的 fnOS ≥ 1.2.0（Node 依赖含原生模块）
- 入库监听最小粒度为 1 分钟（轮询），非实时
- 媒体库匹配按名称进行（`trimmedia.db` 中 `type='MediaDB'` 的 `title`）
- 封面标题为单行显示，过长的媒体库名会超出画面（未做自动缩放）
- 影视更新若调整 `item.posters` 结构或图片目录，需要同步调整 `backend/lib/writer.js`
