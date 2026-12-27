/**
 * 媒体库扫描器
 * 扫描用户配置的媒体库根目录，识别影片/剧集条目，收集海报图。
 *
 * 目录约定：
 * - 媒体库根目录（如 /vol1/媒体/电影）下的每个子文件夹 = 一部影片/剧集
 * - 或直接放置的视频文件 = 一部电影
 * - 目录内海报识别顺序：
 *     {name}-poster.png | {name}-poster.jpg (电影/剧集)
 *     poster.png / poster.jpg               (剧集通用)
 *     folder.jpg / folder.png               (通用)
 * - backdrop / fanart 单独作为横版素材
 */
const fs = require("fs");
const path = require("path");

const VIDEO_EXT = [
  ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".ts", ".m4v",
  ".rmvb", ".rm", ".mpeg", ".mpg", ".m2ts", ".iso", ".bdmv", ".ogg", ".strm",
];

function isVideo(file) {
  return VIDEO_EXT.includes(path.extname(file).toLowerCase());
}

/** 取路径的"入库时间"（毫秒）：优先创建时间 birthtime，其次状态变更时间 ctime，最后修改时间 mtime */
function addedTimeMs(p) {
  try {
    const st = fs.statSync(p);
    return st.birthtimeMs || st.ctimeMs || st.mtimeMs || 0;
  } catch (e) {
    return 0;
  }
}

/** 计算一个条目（目录+视频文件）的入库时间：取目录与其中视频文件里最新的那个 */
function itemAddedTime(dir, videos) {
  let t = dir ? addedTimeMs(dir) : 0;
  for (const v of videos || []) {
    const vt = addedTimeMs(v);
    if (vt > t) t = vt;
  }
  return t;
}

/** 在单个目录中按标准命名找海报 */
function findPosterInDir(dir, mediaName) {
  if (!fs.existsSync(dir)) return null;
  const candidates = [
    `${mediaName}-poster.png`,
    `${mediaName}-poster.jpg`,
    `${mediaName}-poster.jpeg`,
    `poster.png`,
    `poster.jpg`,
    `poster.jpeg`,
    `folder.jpg`,
    `folder.png`,
  ];
  for (const c of candidates) {
    const p = path.join(dir, c);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  try {
    const files = fs.readdirSync(dir);
    const img = files.find(
      (f) =>
        /\.(png|jpe?g|webp)$/i.test(f) &&
        !/backdrop|fanart|logo|thumb|season/i.test(f)
    );
    if (img) return path.join(dir, img);
  } catch (e) {}
  return null;
}

/** 在本层 + 一层子目录中找海报（剧集 season 场景） */
function findPosterInTree(dir, name) {
  let p = findPosterInDir(dir, name);
  if (p) return p;
  try {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) {
        p = findPosterInDir(path.join(dir, d.name), name);
        if (p) return p;
      }
    }
  } catch (e) {}
  return null;
}

function imageIndex(files) {
  const index = new Map();
  for (const f of files) {
    if (f.isFile() && /\.(png|jpe?g|webp)$/i.test(f.name)) {
      index.set(path.parse(f.name).name.toLowerCase(), f.name);
    }
  }
  return index;
}

function findArtwork(files, name, kind) {
  const stems = kind === "wide" ? ["backdrop", "fanart"] : ["poster", "folder", "cover"];
  const names = stems.map(s => `${name}-${s}`);
  if (kind === "poster") names.push(name);
  names.push(...stems);
  for (const stem of names) {
    const file = files.get(stem.toLowerCase());
    if (file) return file;
  }
}

function scanLibrary(root) {
  if (!fs.existsSync(root)) return null;
  const items = [];

  // 1. 子目录作为条目（一部影片/剧集一个文件夹）
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const subDirs = entries.filter(d => d.isDirectory());
  for (const d of subDirs) {
    const dir = path.join(root, d.name);
    let candidates;
    try { candidates = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    const videos = [];
    // 本层视频
    const direct = candidates.filter((c) => c.isFile() && isVideo(c.name));
    for (const c of direct) videos.push(path.join(dir, c.name));
    // 一层子目录中的视频（如 Season 1/xxx.mkv）
    for (const c of candidates) {
      if (c.isDirectory()) {
        try {
          const sub = fs.readdirSync(path.join(dir, c.name), { withFileTypes: true });
          for (const s of sub) {
            if (s.isFile() && isVideo(s.name)) videos.push(path.join(dir, c.name, s.name));
          }
        } catch (e) {}
      }
    }
    if (videos.length === 0) continue;
    const images = imageIndex(candidates);
    const wide = findArtwork(images, d.name, "wide");
    const poster = findArtwork(images, d.name, "poster");
    items.push({
      title: d.name,
      dir,
      videos,
      posterPath: poster ? path.join(dir, poster) : findPosterInTree(dir, d.name),
      backdropPath: wide ? path.join(dir, wide) : null,
      addedTime: itemAddedTime(dir, videos),
    });
  }

  // 2. 根目录下直接的视频文件（整库是一堆散片）
  const directVideos = entries.filter(c => c.isFile() && isVideo(c.name));
  const images = imageIndex(entries);
  for (const video of directVideos) {
    const name = path.parse(video.name).name;
    const poster = findArtwork(images, name, "poster");
    const wide = findArtwork(images, name, "wide");
    const videos = [path.join(root, video.name)];
    items.push({
      title: name,
      dir: root,
      videos,
      posterPath: poster ? path.join(root, poster) : null,
      backdropPath: wide ? path.join(root, wide) : null,
      addedTime: itemAddedTime(null, videos),
    });
  }

  if (items.length === 0) return null;
  // 按入库时间从最近到最旧排序（封面优先选用最近入库的影片海报）
  items.sort((a, b) => (b.addedTime || 0) - (a.addedTime || 0));
  return { name: path.basename(root), path: root, items };
}

// 各目录独立扫描，统一按入库时间排序。STRM 仅按文件名匹配本地图片，不打开链接。
function scanSources(paths, name) {
  const items=[], unavailable=[], seen=new Set();
  for (const root of paths) {
    try {
      const real=fs.realpathSync(root);
      if (seen.has(real)) continue;
      seen.add(real);
      const lib=scanLibrary(root);
      if(lib) for (const item of lib.items) items.push(item);
    } catch { unavailable.push(root); }
  }
  items.sort((a,b)=>b.addedTime-a.addedTime);
  return {path:paths[0], paths, name:name || path.basename(paths[0]), items, unavailable};
}

module.exports = {
  scanSources,
  isVideo,
  VIDEO_EXT,
  scanLibrary,
  findPoster: findPosterInTree,
  addedTimeMs,
};
