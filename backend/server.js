/**
 * 影视封面套件 - 主服务
 *
 * 能力：
 * 1. 媒体库封面大图生成（十二种风格，1920x1080）
 * 2. 自动写入飞牛影视：写入封面并通过影视网页启用和核验自定义模式
 * 3. 定时全量更新（node-cron，默认每天凌晨 1 点）+ 手动一键触发
 *
 * 路由前缀：
 * - 本地开发：PORT（默认 5170）
 * - 飞牛统一网关：{TRIM_APPDEST}/app.sock，前缀 /app/media-cover
 * 双前缀：/api 与 ${GATEWAY_PREFIX}/api
 */
// 随进程启动读取，不能把升级后磁盘上的版本误报为正在运行的版本。
const version = require('./package.json').version;
const express = require("express");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cron = require("node-cron");
const watcher = require("./lib/watcher");
const history = require("./lib/history");

const configMod = require("./lib/config");
const scanner = require("./lib/scanner");
const {sources,matchLibrary,dbPaths,repairLegacyGroups,joinedTeamPath} = require('./lib/library-paths');
const covergen = require("./lib/covergen");
const sharp = require("sharp");
const writer = require("./lib/writer");
const uiUpdater = require("./lib/uiupdater");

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
};
// 仅缓存最近一轮的小图；客户端不能用任意文件路径读取 NAS。
const thumbnails = new Map();

function log(msg) {
  const line = `[${new Date().toLocaleString("zh-CN", { hour12: false })}] ${msg}`;
  state.log.push(line);
  if (state.log.length > 200) state.log = state.log.slice(-200);
  console.log(line);
}

// ============ 静态资源 ============
const publicDir = path.join(__dirname, "public");
app.use(`${GATEWAY_PREFIX}/`, express.static(publicDir));
app.use("/", express.static(publicDir));

// ============ 辅助函数 ============
function api(handler) {
  return async (req, res) => {
    try {
      const data = await handler(req, res);
      res.json({ ok: true, data });
    } catch (e) {
      log(` API 错误 ${req.method} ${req.path}: ${e.message}`);
      res.status(500).json({ ok: false, error: e.message });
    }
  };
}

function getGatewayUser(req) {
  return {
    uid: req.headers["x-trim-userid"],
    isAdmin: ["true","1"].includes(req.headers["x-trim-isadmin"]),
    username: req.headers["x-trim-username"],
  };
}

// 只在本机开发端口或飞牛管理员网关提供配置、预览及写入服务。
app.use(['/api', `${GATEWAY_PREFIX}/api`], (req,res,next)=>{
  if (process.env.TRIM_APPDEST && !getGatewayUser(req).isAdmin) {
    return res.status(403).json({ok:false,error:'仅限飞牛管理员'});
  }
  res.set('Cache-Control','no-store');
  next();
});
function coverOptions(cfg,lib) {
  const old = cfg.titleConfig?.[lib.name] || cfg.titleConfig?.[path.basename(lib.path)] || [];
  const custom = cfg.libraryOptions?.[lib.path] || {};
  return {style:cfg.style, background:cfg.background, color:cfg.color, blur:cfg.blur, font:cfg.font,
    showEnglish:cfg.showEnglish, ...custom,
    zhName:(custom.zhName ?? old[0]) || cfg.mediaNames?.[lib.path] || lib.name,
    enName:custom.enName ?? old[1] ?? ''};
}
function scanGroup(paths,name) {
  if (paths.some(joinedTeamPath)) throw new Error('旧目录无法唯一定位，请重新登录并读取，或逐行填写真实路径');
  return scanner.scanSources(paths,name);
}
function ensureItems(lib) {
  if(lib.items.length) return;
  if(lib.unavailable.length) throw new Error('目录不可访问，请核对 NAS 真实路径和权限');
  throw new Error('目录中未找到影片');
}
function demoLibrary() {
  const dir=path.join(__dirname,'samples');
  const items=Array.from({length:12},(_,i)=>({
    posterPath:path.join(dir,`${i}.jpg`),
    backdropPath:i<3?path.join(dir,i===0?'backdrop.jpg':`scene-${i}.jpg`):null,
  }));
  return {name:'电影',path:'',items};
}
// 滑动配色和切换风格不重复遍历 NAS；正式生成始终重新扫描。
let lastScan, previewJobs=0;
app.post(['/api/preview',`${GATEWAY_PREFIX}/api/preview`],async(req,res)=>{
  if (previewJobs>=3) return res.status(429).json({error:'预览繁忙，请重试'});
  previewJobs++;
  try {
    const {root,options={},format='png',refresh}=req.body;
    if (root && (typeof root!=='string' || !path.isAbsolute(root))) throw new Error('请填写绝对路径');
    const cfg=root?configMod.loadConfig():{};
    const paths=root?sources(req.body.sources ? {mediaSources:{[root]:req.body.sources}} : cfg,root):[];
    const name=req.body.libraryName || cfg.mediaNames?.[root];
    const key=JSON.stringify([paths,name]);
    if (!lastScan || refresh || lastScan.key!==key || Date.now()-lastScan.time>60000) {
      lastScan={key,time:Date.now(),lib:root?scanGroup(paths,name):demoLibrary()};
    }
    ensureItems(lastScan.lib);
    const enc=await covergen.renderCover(lastScan.lib,options,covergen.normalizeFormat(format));
    res.set('X-Cover-Style',enc.style).type(enc.ext).send(enc.buffer);
  } catch(e) {if(!res.destroyed) res.status(400).json({error:e.message});}
  finally {previewJobs--;}
});
app.get(['/api/thumb/:id',`${GATEWAY_PREFIX}/api/thumb/:id`],(req,res)=>{
  const thumb=thumbnails.get(req.params.id);
  if(!thumb) return res.sendStatus(404);
  res.type('jpg').send(thumb);
});
async function applyCover(cfg,dbs,lib,enc,file,session) {
  let expectedPoster;
  const name=cfg.mediaNames?.[lib.path] || lib.name;
  let db;
  try { db=matchLibrary(dbs,lib,name); }
  catch (err) {
    if (err.code!=='VERIFY_LIBRARY_ON_WEB' || !cfg.mediaUser || !cfg.mediaPass) throw err;
    log(`${name} · 数据库路径未核实，改用影视设置页核对目录`);
  }
  if(db?.guid) {
    try {
      const imgRoot=cfg.metaDir?path.join(cfg.metaDir,'img'):writer.discoverImgRoot()||writer.imgRootFromPath(dbPaths(db.path)[0],'');
      const result=await writer.writeMediaDbPoster({guid:db.guid,cover:enc.buffer,ext:enc.ext,imgRoot});
      expectedPoster=result.relPath;
    } catch(e) { if(!session) throw e; log(`${name} · ${e.message}`); }
  }
  if (!session) {
    if (!expectedPoster) throw new Error('未匹配媒体库，也未配置影视账号');
    return {applied:false,detail:'已写入，请在「媒体库」保存影视管理员账号以自动启用自定义封面'};
  }
  try {
    const job=await session.prepare({image:enc.buffer,animated:enc.ext==='gif',libraryName:db?.title?.trim()||name,expectedPaths:lib.paths,
      imagePath:file,expectedPoster});
    return {job};
  } catch(err) {
    const detail=uiUpdater.safeReason(err,'影视网页操作');
    if (!expectedPoster) throw new Error(detail);
    return {applied:false,detail:`已写入，${detail}`};
  }
}
// 只允许在已配置的目录集合内选择；空数组绝不解释成“全部”。
function selectedDirs(cfg,body={}) {
  const configured=[...new Set(cfg.mediaDirs.filter(Boolean))];
  if (!configured.length) throw new Error('请先添加媒体库');
  if (!body || typeof body!=='object' || Array.isArray(body)) throw new Error('生成范围无效');
  const modes=['root','roots','all'].filter(key=>Object.hasOwn(body,key));
  if (modes.length>1 || (modes.length===0 && Object.keys(body).length)) throw new Error('生成范围无效');
  // 兼容 1.2 的 {root:""} 和空请求。
  if(!modes.length || body.all===true || body.root==='') return configured;
  const selected=modes[0]==='root'?[body.root]:body.roots;
  if(!Array.isArray(selected) || !selected.length) throw new Error('请至少选择一个媒体库');
  if(selected.some(d=>typeof d!=='string' || !configured.includes(d))) throw new Error('媒体库列表已变化，请刷新后重试');
  return [...new Set(selected)];
}
async function runUpdate(trigger='manual',cfg=configMod.loadConfig(),selection=null,design={}) {
  if(state.running) return;
  state.running=true;
  const result={trigger,design,started:new Date().toISOString(),libraries:0,banners:0,updates:0,pending:0,errors:[],details:[],entries:[]};
  const session=cfg.autoWrite && cfg.mediaUser && cfg.mediaPass ? uiUpdater.createCoverSession({
    username:cfg.mediaUser,password:cfg.mediaPass,baseUrl:cfg.mediaWebUrl||'http://localhost:8005',
  }) : null;
  const checks=new Map();
  function record(entry,{applied,failed,detail}) {
    delete entry.note;
    if(applied) {result.updates++;entry.status='applied';}
    else if(failed) {
      entry.status='failed';entry.error=detail;
      result.errors.push(`${entry.root} · ${detail}`);
    } else {result.pending++;entry.status='pending';entry.note=detail;}
    log(`${entry.name} · ${detail}`);
  }
  state.currentResult=result;
  thumbnails.clear();
  try {
    const dirs=selection||selectedDirs(cfg);
    result.entries=dirs.map(root=>({
      root,name:cfg.mediaNames?.[root]||path.basename(root),
      style:covergen.normalizeStyle(design.style||cfg.libraryOptions?.[root]?.style||cfg.style),
      status:'waiting',
    }));
    log(`v${version} · ${cfg.autoWrite?'更新':'生成'}封面 · ${dirs.length} 个媒体库`);
    let dbs=[];
    if(cfg.autoWrite) {
      try { dbs=await writer.listMediaDbs(); } catch { log('无法直接读取影视，将尝试网页上传'); }
    }
    for (const entry of result.entries) {
      const {root}=entry;
      try {
        entry.status='rendering';
        const lib=scanGroup(sources(cfg,root),cfg.mediaNames?.[root]);
        if(lib.paths.length>1) log(`${lib.name} · ${lib.paths.length} 个目录 · ${lib.items.length} 项`);
        ensureItems(lib);
        if(lib.unavailable.length) log(`${lib.name} · 跳过 ${lib.unavailable.length} 个不可访问的目录`);
        result.libraries++;
        const enc=await covergen.renderCover(lib,{...coverOptions(cfg,lib),...design},cfg.outputFormat);
        entry.style=enc.style;
        const file=await saveBanner(cfg,lib,enc);
        entry.output=file;
        entry.status='generated';
        result.banners++;
        result.details.push(file);
        try {
          const thumb=await sharp(enc.buffer).resize(288,162).jpeg({quality:82}).toBuffer();
          entry.thumb=crypto.randomUUID();
          thumbnails.set(entry.thumb,thumb);
        } catch { /* 缩略图不影响导出或更新 */ }
        log(`${lib.name} · ${enc.width} × ${enc.height} · ${file}`);
        if(cfg.autoWrite) {
          entry.status='applying';
          const outcome=await applyCover(cfg,dbs,lib,enc,file,session);
          if(outcome.job) {
            checks.set(outcome.job,entry);
            entry.status='verifying';
          } else record(entry,outcome);
        }
      } catch(e) {
        entry.status='failed';
        entry.error=e.message;
        const error=`${root} · ${e.message}`;result.errors.push(error);log(error);
      }
    }
    if(checks.size) {
      log(`核验影视首页 · ${checks.size} 个媒体库`);
      try {
        await session.verify([...checks.keys()],(job,note)=>{
          const entry=checks.get(job);
          if(job.result) {record(entry,job.result);checks.delete(job);return;}
          entry.note=note;log(`${entry.name} · ${note}`);
        });
      } finally {
        for(const [job,entry] of checks) record(entry,job.result||{detail:'影视首页核验中断'});
      }
    }
  } catch(e) {result.errors.push(e.message);log(e.message);}
  finally {
    await session?.close();
    result.finished=new Date().toISOString();
    state.running=false; state.lastRun=result.finished; state.lastResult=result; state.currentResult=null;
    history.add(result);
    log(`已生成 ${result.banners} · 已应用 ${result.updates} · 待确认 ${result.pending} · 失败 ${result.errors.length}`);
  }
}

function sanitize(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, "_").trim() || "untitled";
}

/** 保存媒体库横幅：优先 outputDir（用户自选目录），否则 metaDir/covers；使用已编码的 buffer 与格式 */
async function saveBanner(cfg, lib, enc) {
  const ext = (enc && enc.ext) || covergen.normalizeFormat(cfg.outputFormat || "png");
  const buf = enc && enc.buffer;
  const dup = cfg.mediaDirs.filter(d=>sanitize(cfg.mediaNames?.[d]||path.basename(d))===sanitize(lib.name)).length>1;
  const fileName=sanitize(lib.name).replace(/^\.+$/, 'untitled');
  const base = fileName+(dup?'-'+crypto.createHash('sha256').update(lib.path).digest('hex').slice(0,6):'');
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
      const tmp = `${outPath}.${crypto.randomUUID()}.tmp`;
      try {fs.writeFileSync(tmp,buf,{flag:'wx'});fs.renameSync(tmp,outPath);}
      finally {fs.rmSync(tmp,{force:true});}
      return outPath;
    } catch (e) {
      lastErr = e;
      log(` 写入失败 ${p}: ${e.message}`);
    }
  }
  throw new Error(`所有输出位置都不可写: ${lastErr && lastErr.message}`);
}

// ============ 定时任务 ============
function setupWatcher(cfg) {
  watcher.start(cfg, () => [...new Set(cfg.mediaDirs.flatMap(d=>sources(cfg,d)).filter(p=>!joinedTeamPath(p)))], added => {
    const latest = configMod.loadConfig();
    const changed = new Set(added.map(item=>item.root));
    const roots = latest.mediaDirs.filter(d=>sources(latest,d).some(p=>changed.has(p)));
    if (latest.watchEnabled && roots.length) void runUpdate('watch', latest, roots);
  });
}
let scheduledTask;
function setupCron(cfg) {
  scheduledTask?.destroy();
  scheduledTask = null;
  if (!cfg.enabled || !cfg.cron) return;
  if (!cron.validate(cfg.cron)) {
    log(` 无效 cron 表达式: ${cfg.cron}`);
    return;
  }
  scheduledTask = cron.schedule(cfg.cron, () => {
    runUpdate("scheduled");
  });
  log(` 定时任务已启动: ${cfg.cron}`);
}

// ============ API ============
// 配置
app.get(["/api/config", `${GATEWAY_PREFIX}/api/config`], api(async (req) => {
  const repaired=[];
  const cfg = configMod.loadConfig(repaired);
  // 返回脱敏配置（不返回敏感字段）
  const user = getGatewayUser(req);
  const hasPassword = Boolean(cfg.mediaPass);
  delete cfg.mediaPass;
  cfg.style = covergen.normalizeStyle(cfg.style);
  return { version, repaired, cfg, user, hasPassword, mediaPassSet: hasPassword };
}));

app.post(["/api/config", `${GATEWAY_PREFIX}/api/config`], api(async (req) => {
  const cfg = configMod.loadConfig();
  const patch = req.body || {};
  const allowed = new Set([...Object.keys(configMod.DEFAULT_CONFIG), 'font','showEnglish','color','blur','previewTitles']);
  const repaired=[];
  const next = repairLegacyGroups({ ...cfg, ...Object.fromEntries(Object.entries(patch).filter(([k])=>allowed.has(k))) },repaired);
  if (!Array.isArray(next.mediaDirs) || next.mediaDirs.some(d=>typeof d!=='string'||!path.isAbsolute(d))) throw new Error('媒体库路径须为绝对路径');
  if (!next.mediaSources || typeof next.mediaSources!=='object' || Array.isArray(next.mediaSources)) throw new Error('媒体库目录无效');
  next.mediaSources=Object.fromEntries(next.mediaDirs.map(d=>[d,sources(next,d)]).filter(([,paths])=>paths.length>1));
  if (next.outputDir && !path.isAbsolute(next.outputDir)) throw new Error('输出目录须为绝对路径');
  if (next.mediaWebUrl && !/^https?:$/.test(new URL(next.mediaWebUrl).protocol)) throw new Error('影视地址须为 HTTP 或 HTTPS');
  if (next.mediaWebUrl!==cfg.mediaWebUrl && !Object.hasOwn(patch,'mediaPass')) next.mediaPass='';
  if (!next.libraryOptions || !next.mediaNames || !next.titleConfig || typeof next.libraryOptions!=='object' || typeof next.titleConfig!=='object' || typeof next.mediaNames!=='object') throw new Error('媒体库设置无效');
  if (typeof next.watchEnabled!=='boolean' || !Number.isInteger(next.watchIntervalMin) || next.watchIntervalMin<1 || next.watchIntervalMin>60) throw new Error('入库监听设置无效');
  if (typeof next.autoWrite!=='boolean') throw new Error('写入开关无效');
  if (!covergen.FORMATS.includes(next.outputFormat)) throw new Error('图片格式无效');
  // 校验 cron
  if (next.cron && !cron.validate(next.cron)) {
    throw new Error(`无效的定时表达式: ${next.cron}`);
  }
  configMod.saveConfig(next);
  setupCron(next);
  if (['watchEnabled','watchIntervalMin','watchCooldownMin','mediaDirs','mediaSources'].some(k => JSON.stringify(cfg[k]) !== JSON.stringify(next[k]))) setupWatcher(next);
  log(" 配置已保存并生效");
  return { saved: true, repaired };
}));

// 扫描预览
app.post(["/api/scan", `${GATEWAY_PREFIX}/api/scan`], api(async (req) => {
  const cfg = configMod.loadConfig();
  const libs=[],repaired=[];
  const group=repairLegacyGroups({mediaDirs:req.body?.mediaDirs ?? cfg.mediaDirs,
    mediaNames:req.body?.mediaNames ?? cfg.mediaNames,mediaSources:req.body?.mediaSources ?? cfg.mediaSources},repaired);
  for (const d of group.mediaDirs.filter(Boolean)) {
    const paths=sources(group,d);
    if(paths.some(joinedTeamPath)) {
      libs.push({path:d,paths,unavailable:paths,itemCount:0,posterCount:0,items:[],needsRepair:true});
      continue;
    }
    const lib = scanner.scanSources(paths,group.mediaNames[d]);
    if (lib.items.length || lib.unavailable.length) {
      libs.push({
        paths:lib.paths,
        unavailable:lib.unavailable,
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
  return { libraries: libs, repaired };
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

const browserInstall = require('./lib/browser-install');
const browserRoutes = ["/api/browser", `${GATEWAY_PREFIX}/api/browser`];
app.get(browserRoutes, api(async () => browserInstall.status()));
app.post(browserRoutes, api(async req => {
  if (!req.is('application/json') || req.body?.confirm !== true) throw new Error('请确认下载浏览器');
  return browserInstall.start();
}));

// 测试影视账号连接（界面登录 + 自动扫描媒体库路径）
app.post(["/api/testauth", `${GATEWAY_PREFIX}/api/testauth`], api(async (req) => {
  const cfg = configMod.loadConfig();
  const user = (req.body && req.body.mediaUser) || cfg.mediaUser;

  const base = (req.body && req.body.apiBase) || cfg.mediaWebUrl || "http://localhost:8005";
  if (!/^https?:$/.test(new URL(base).protocol)) throw new Error("影视地址须为 HTTP 或 HTTPS");
  const pass = req.body?.mediaPass ?? (base===cfg.mediaWebUrl?cfg.mediaPass:"");
  if (!user || !pass) throw new Error("请填写影视账号和密码");
  let libs;
  try {
    libs = await uiUpdater.listLibraries({username:user, password:pass, baseUrl:base, headless:true});
  } catch (err) {
    if (err.code === 'BROWSER_MISSING') return {needBrowser:true};
    throw err;
  }
  return {
    user,
    baseUrl: base,
    libraries: libs.map((l) => l.name),
    groups: libs.filter(l=>l.paths?.length || l.unresolved?.length),
    libraryPaths: libs.map((l) => l.path).filter(Boolean),
    mediaNames: Object.fromEntries(libs.filter(l=>l.path).map(l=>[l.path,l.name])),
    ok: true,
  };
}));

// 立即更新
app.post(["/api/run", `${GATEWAY_PREFIX}/api/run`], api(async (req) => {
  if (state.running) throw new Error("已有任务在运行，请稍后");
  // 异步执行，先返回
  const cfg=configMod.loadConfig();
  const selected=selectedDirs(cfg,req.body);
  if(req.body?.autoWrite!==undefined && req.body.autoWrite!==cfg.autoWrite) throw new Error('写入设置已变化，请刷新后重试');
  // 统一样式只对本次任务生效，不接受标题、输出路径或账号等配置。
  const design={};
  if(req.body?.design) {
    const shared=req.body.design;
    if(!covergen.STYLES.includes(shared.style)) throw new Error('无效的封面风格');
    for (const k of ['style','background','color','blur','font','showEnglish']) {
      if (Object.hasOwn(shared,k)) design[k]=shared[k];
    }
  }
  void runUpdate("manual",cfg,selected,design);
  return { started: true, count:selected.length };
}));

// 状态
app.get(["/api/status", `${GATEWAY_PREFIX}/api/status`], api(async () => {
  return {
    version,
    running: state.running,
    watcher: watcher.status(),
    currentResult: state.currentResult || null,
    lastRun: state.lastRun,
    lastResult: state.lastResult,
    log: state.log.slice(-60),
    env: {
      appdest: process.env.TRIM_APPDEST || null,
      pkgetc: process.env.TRIM_PKGETC || null,
      pkgvar: process.env.TRIM_PKGVAR || null,
    },
  };
}));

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
  log("历史记录已清空");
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
      log(`v${version} · 服务已启动（Unix Socket: ${sock}）`);
      callback && callback();
    });
    server.on("error", (e) => {
      log(` Socket 监听失败: ${e.message}`);
      process.exit(1);
    });
  } else {
    const server = app.listen(PORT, "127.0.0.1", () => {
      log(`v${version} · 服务已启动（开发模式: http://127.0.0.1:${server.address().port}${GATEWAY_PREFIX}/）`);
      callback && callback();
    });
  }
}

function main() {
  const repaired=[];
  const cfg = configMod.loadConfig(repaired);
  setupCron(cfg);
  setupWatcher(cfg);
  listen(() => {
    for (const {name,count} of repaired) log(`${name} · 已拆分旧版拼接路径 · ${count} 个目录`);
    // 安装后首次启动立即跑一次（updateNow 开关）
    if (cfg.updateNow) {
      log("检测到 updateNow，立即执行一次全量更新");
      const next = { ...cfg, updateNow: false };
      configMod.saveConfig(next);
      runUpdate("first-run");
    }
  });
}

main();
