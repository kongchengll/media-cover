# 影视封面套件 1.3.1

在飞牛 fnOS 上预览、生成和应用媒体库封面。可以单独设计每个库，勾选多个库批量生成，或一次处理全部媒体库。

[下载安装包 media-cover-1.3.1.fpk](https://github.com/kongchengll/media-cover/releases/download/v1.3.1/media-cover-1.3.1.fpk) · [全部版本](https://github.com/kongchengll/media-cover/releases)

![封面设计与十二种模板预览](docs/screenshot.png)

## 安装与升级

- 适用于 x86-64 的 fnOS 1.2.0 及以上版本，依赖应用中心的 Node.js 22、Python 3.12 和统一网关。下载 `.fpk` 后，在应用中心选择「手动安装」，用管理员账号打开套件。
- 1.3.1 修复了最低系统版本误设导致 fnOS 1.2.x 无法安装的问题。旧版的左右分栏和胶片长条分别映射到斜切主视觉和胶片票根。
- 新装默认关闭自动应用、定时和入库监听。升级前建议备份套件配置、影视数据库和原封面，升级后检查自动任务和应用开关。

## 生成封面

1. 打开「封面设计」即可用内置样片试排。点击预览看大图，或下载当前封面。预览不会修改影视。
2. 在「媒体库」逐行填写 NAS 绝对路径，或用影视管理员账户「登录并读取」。扫描后选择媒体库，或保存并返回。
3. 「默认样式」控制各库共用的排版，默认样式中的标题只用于样片。选择具体媒体库可单独设置模板、配色、文字、字体和背景。点击「跟随默认」清除该库的独立设置。
4. 在「批量生成」里勾选一个或多个库。选择统一样式只对本次任务生效，仍保留各库标题。也可在「任务记录」点击「全部生成」、查看结果缩略图或重试失败项。历史记录保留最近 50 次任务。
5. 图片默认写入应用数据目录下的 `covers`，也可指定绝对输出路径。同名输出会被替换。定时任务按 NAS 本地时间处理全部已配置目录。入库监听默认每 3 分钟检查一次根目录，检测到变化后只更新受影响的库，默认冷却 10 分钟。

## 图片与写入

- 静态 PNG、JPG 为 1920 × 1080，动态 GIF 为 960 × 540、24 帧循环。动画播放由影视客户端决定。
- 按文件系统时间排序，读取 `poster.*`、`folder.*`、`影片名-poster.*`、`backdrop.*`、`fanart.*` 等。去掉重复或损坏的素材，数量不足时自动简化排版。支持直接存放的影片、影片文件夹和一层季目录。
- **开启「应用到飞牛影视」会修改影视封面。** 手动应用需要确认，定时和入库任务会自动执行。建议先用单个库试用。套件先保存输出，再尝试匹配本机 `trimmedia.db` 的 `MediaDB` 条目并写入 `img`，通过事务更新 `item.posters` 等字段。无法直写且配置了影视账户时，会尝试用 Playwright 网页上传。请确保本机媒体库和影视地址指向同一实例。
- 网页登录和上传需要 Chromium。安装脚本会尝试联网安装，失败可检查应用数据目录的 `install.log`。手动配置路径和本地生成不依赖浏览器。密码不会通过配置接口返回，仍会保存在 NAS 本地配置文件中。套件以 root 身份运行，仅向受信任的管理员开放。
- 本项目是第三方社区应用。影视版本更新后若数据库结构或目录发生变化，可能需要适配。

## 构建与验证

- 正式源码在 `frontend/` 和 `backend/`。`backend/public/` 和 `media-cover/app/server/` 是构建副本。
- 本地调试时在 `backend/` 运行 `npm ci`，将 `frontend/` 的内容复制到 `backend/public/`，从项目根目录执行 `node backend/server.js`，访问 `http://127.0.0.1:5170/app/media-cover/`。建议使用独立的 `TRIM_PKGETC`、`TRIM_PKGVAR` 目录。
- `node scripts/gen-style-samples.js` 可重新生成插图和风格缩略图。`node scripts/test-e2e.js` 使用临时目录、模拟 SQLite 和回环端口，需要带 sqlite3 的 Python，可用 `TEST_PYTHON` 指定。测试不连接真实影视。
- 将 `fnpack` 放入 `tools/` 或系统 PATH，运行 `node scripts/build.js` 安装 Linux x64 依赖并生成 `media-cover.fpk`。已有匹配的 Linux 依赖时可运行 `node scripts/build.js --offline`。

## 字体与设计参考

随包提供 [Noto Sans SC Bold 和 Noto Serif SC Regular](https://github.com/notofonts/noto-cjk)，遵循 [SIL Open Font License 1.1](backend/fonts/OFL.txt)。样片由本地脚本生成。封面构图参考 [LibraryCoverStudio](https://github.com/HappyQuQu/library-cover-studio)，界面主题参考 [DawnUI](https://github.com/csuyincs-creator/dawnui)。模板渲染和前端由本项目独立实现，无需加载远程组件或字体。
