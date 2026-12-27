// 网页中的一行对应一个媒体库，文件夹列的每一项都是独立的来源。
const fs = require('node:fs');
const path = require('node:path');

// 供 Playwright 在页面内执行，不能引用 Node 作用域。
function readRows(target) {
  const result = [];
  for (const row of document.querySelectorAll('table tr, [role="row"], [class*="table-row"]')) {
    let cells = [...row.querySelectorAll('td, [role="gridcell"]')];
    if (!cells.length) cells = [...row.children].filter(c=>/cell/i.test(c.className));
    if (cells.length < 2) continue;
    const name = (cells[0].innerText || cells[0].textContent || '').trim();
    const cell = cells[1];
    // innerText 保留 div、br 和列表项的换行，行内标签则另行提取。
    const children = [...cell.children].map(c=>(c.innerText || c.textContent || '').trim()).filter(Boolean);
    const text = children.length>1 && children.every(s=>/^(?:团队文件\s*\/|存储空间.*\/|\/)/.test(s))
      ? children.join('\n') : cell.innerText || cell.textContent || '';
    if (target) {
      if (name===target.name) result.push({name,text,row});
    } else if (name && text.includes('/') && !result.some(r=>r.name===name && r.text===text)) {
      result.push({name,text});
    }
  }
  if (!target) return result;
  if (result.length!==1) throw new Error(result.length?'影视中存在同名媒体库':'影视中未找到对应媒体库');
  const {name,text,row}=result[0];
  if (target.text===undefined) return {name,text};
  if (text!==target.text) throw new Error('媒体库目录已变化，请重新读取');
  let buttons=row.querySelectorAll('button[aria-haspopup="true"],button[aria-haspopup="menu"],[role="button"][aria-haspopup="menu"]');
  if (!buttons.length) {
    buttons=[...row.querySelectorAll('button,[role="button"]')].filter(el=>{
      const caption=el.getAttribute('aria-label')||el.title||el.textContent;
      return /^(编辑|更换|修改)(媒体库)?封面$/.test(caption.replace(/\s/g,''));
    });
  }
  if (buttons.length!==1) throw new Error('无法唯一定位媒体库的编辑菜单');
  return buttons[0];
}

function splitFolders(text) {
  const lines=String(text).split(/[\r\n]+/).map(s=>s.trim());
  const parts=lines.flatMap(line=>{
    if (/^\/vol\d+\/团队文件\//.test(line)) return [line];
    // 部分表格会把多个行内标签串在一起，按下一项的前缀恢复边界。
    return line.split(/(?=团队文件\s*\/|存储空间\s*\d+\s*\/)|(?<=\/)(?=\/vol\d+\/)/);
  });
  return [...new Set(parts.map(s=>s.trim().replace(/\/+$/,''))
    .filter(s=>s.includes('/') && !s.split('/').includes('..')))];
}

function normalizeRoot(value) {
  const clean=path.normalize(value.trim());
  return clean===path.parse(clean).root ? clean : clean.replace(/[\\/]$/,'');
}
// 只在下一个完整绝对路径前识别分隔符，保留文件名中的空格、标点。
function dbPaths(value) {
  const found=new Set();
  function collect(input,depth) {
    if (!input || depth>5) return;
    if (Array.isArray(input)) {
      for (const part of input) collect(part,depth+1);
    } else if (typeof input==='object') {
      for (const [key,child] of Object.entries(input)) {
        if (/^(?:paths?|folders?|directories|directory|locations?)$/i.test(key)) collect(child,depth+1);
      }
    } else if (typeof input==='string') {
      const raw=input.trim();
      if (/^[\[{"]/.test(raw)) {
        try {collect(JSON.parse(raw),depth+1);return;} catch { /* 继续检查独立路径 */ }
      }
      const parts=raw.split(/(?:[\r\n\t\0]+|\s*[,;|，；]+\s*(?=\/|[a-z]:[\\/])|:(?=\/vol\d+\/))/i);
      // 目录本身也可能包含标点，优先保留实际存在的完整目录。
      if (parts.length>1 && path.isAbsolute(raw) && directory(raw)) {
        found.add(normalizeRoot(raw));return;
      }
      for (const part of parts) {
        const p=part.trim();
        if (path.isAbsolute(p)) found.add(normalizeRoot(p));
      }
    }
  }
  collect(value,0);
  return [...found];
}
function directory(p) {
  try {return fs.statSync(p).isDirectory();} catch {return false;}
}
function volumes() {
  try {return fs.readdirSync('/').filter(d=>/^vol\d+$/.test(d)).map(d=>'/'+d);} catch {return [];}
}
function uniqueExisting(paths) {
  const found = new Map();
  for (const p of new Set(paths)) {
    if (!directory(p)) continue;
    try {found.set(fs.realpathSync(p),p);} catch {}
  }
  return [...found.values()];
}
function resolveFolder(text,known,vols) {
  const team=text.match(/^团队文件\s*(\/.+)$/);
  const personal=text.match(/^存储空间\s*(\d+)\s*\/[^/]*的文件(\/.+)$/);
  if (!team && !personal && !path.isAbsolute(text)) return null;
  const shown=team?.[1] || personal?.[2] || text;
  if (!team && !personal && directory(shown)) return shown;
  const vol=personal?`/vol${personal[1]}`:shown.match(/^\/vol\d+(?=\/)/)?.[0];
  const suffix=vol && !personal ? shown.slice(vol.length) : shown;
  const candidates=known.filter(p=>{
    const normalized=p.split(path.sep).join('/');
    return (!vol || normalized.startsWith(vol+'/')) && normalized.endsWith(suffix);
  });
  const dbMatches=uniqueExisting(candidates);
  if (dbMatches.length===1) return dbMatches[0];
  if (dbMatches.length>1) return null;
  let possible=[];
  if (team || !vol) {
    possible=vols.flatMap(v=>['','/@team','/@teamspace','/@share','/团队文件'].map(base=>v+base+shown));
    if (team) {
      possible.push(shown);
      // 已从本机数据库确定同一共享文件夹的挂载位置时，复用该前缀。
      const share=shown.split('/')[1];
      for (const knownPath of known) {
        const normalized=knownPath.split(path.sep).join('/');
        const index=normalized.indexOf('/'+share+'/');
        if (index>0) possible.push(normalized.slice(0,index)+shown);
      }
    }
  } else {
    possible.push(vol+suffix);
    try {
      for(const uid of fs.readdirSync(vol).filter(s=>/^\d+$/.test(s))) possible.push(`${vol}/${uid}${suffix}`);
    } catch {}
  }
  const resolved=uniqueExisting(possible);
  return resolved.length===1?resolved[0]:null;
}
function discover(rows, dbs=[], vols=volumes()) {
  const groups=[];
  for (const {name,text} of rows) {
    const folders=splitFolders(text);
    if (!folders.length) continue;
    if (groups.some(g=>g.name===name)) throw new Error(`媒体库「${name}」重名，请先区分库名`);
    const known=dbs.filter(d=>d.title===name).flatMap(d=>dbPaths(d.path));
    const paths=[],unresolved=[];
    for (const folder of folders) {
      const p=resolveFolder(folder,known,vols);
      if (p) paths.push(p); else unresolved.push(folder);
    }
    const unique=[...new Set(paths)];
    groups.push({name,path:unique[0]||'',paths:unique,unresolved});
  }
  return groups;
}
// 旧版读取团队文件时丢掉了首项标签，并把后续标签夹在一条路径中。
// 只修复不存在的拼接路径，真实存在的同名子目录不应拆开。
function joinedTeamPath(root) {
  return typeof root==='string' && root.includes('/团队文件/') &&
    !/^\/vol\d+\/团队文件\//.test(root) && !directory(root);
}
function repairLegacyGroups(cfg, changes=[], vols) {
  if (!Array.isArray(cfg.mediaDirs) || !cfg.mediaDirs.some(joinedTeamPath)) return cfg;
  const mediaDirs=[...cfg.mediaDirs], mediaSources={...cfg.mediaSources};
  const mediaNames={...cfg.mediaNames}, libraryOptions={...cfg.libraryOptions};
  const occupied=new Set(mediaDirs.flatMap(d=>Array.isArray(mediaSources[d])?[d,...mediaSources[d]]:[d]));
  const mounts=vols ?? volumes();
  for (const [index,old] of mediaDirs.entries()) {
    if (!joinedTeamPath(old)) continue;
    const stored=mediaSources[old] ?? [old];
    if (!Array.isArray(stored) || stored[0]!==old || stored.some(p=>typeof p!=='string')) continue;
    if (old.split('/').includes('..') || /[\0\n\r]/.test(old)) continue;
    const folders=splitFolders(old);
    if (folders.length<2 || !folders.slice(1).every(p=>p.startsWith('团队文件/'))) continue;
    if (!/^\/vol\d+\//.test(folders[0]) && folders[0].startsWith('/')) folders[0]='团队文件'+folders[0];
    const resolved=folders.map(folder=>resolveFolder(folder,[],mounts));
    // 不猜测存储卷，不丢弃暂未挂载的目录，也不覆盖其他库已有的设置。
    if (resolved.some(p=>!p || occupied.has(p))) continue;
    const paths=[...new Set([...resolved,...stored.slice(1)])];
    const first=paths[0];
    if (mediaNames[first] && mediaNames[first]!==mediaNames[old]) continue;
    if (libraryOptions[first] && libraryOptions[old]) continue;
    mediaDirs[index]=first;
    mediaSources[first]=paths;
    mediaNames[first]=mediaNames[old] || path.basename(first);
    if (libraryOptions[old]) libraryOptions[first]=libraryOptions[old];
    delete mediaSources[old];delete mediaNames[old];delete libraryOptions[old];
    paths.forEach(p=>occupied.add(p));
    changes.push({name:mediaNames[first],count:paths.length,old,paths});
  }
  return {...cfg,mediaDirs,mediaSources,mediaNames,libraryOptions};
}
function sources(cfg,root) {
  const paths=cfg.mediaSources?.[root] ?? [root];
  if (!Array.isArray(paths) || paths[0]!==root || paths.some(p=>typeof p!=='string' || !path.isAbsolute(p) || /[\0\n\r]/.test(p))) {
    throw new Error('请填写每个文件夹在 NAS 上的绝对路径');
  }
  return [...new Set(paths)];
}
function matchLibrary(dbs,lib,name) {
  const roots=new Set((lib.paths || [lib.path]).map(normalizeRoot));
  const named=dbs.filter(d=>d.title?.trim()===name);
  const byPath=dbs.map(db=>({db,paths:dbPaths(db.path)})).filter(row=>row.paths.some(p=>roots.has(p)));
  if (byPath.length>1 || named.length>1) throw new Error('媒体库匹配不唯一，请检查重名或共用目录');
  const match=byPath[0];
  if (match && ((named.length && named[0]!==match.db) || (roots.size>1 && !named.length))) {
    throw new Error('目录指向其他媒体库，已停止写入');
  }
  if (match && match.paths.every(p=>roots.has(p))) return match.db;
  if (!match && named.length===1 && !named[0].path && roots.size===1) return named[0];
  if (match || named.length) {
    // 路径无法确认时不按名称猜测 GUID。网页上传前必须独立核验实际目录。
    const err=new Error('数据库目录未能核实，请配置影视账号后重新读取媒体库');
    err.code='VERIFY_LIBRARY_ON_WEB';
    throw err;
  }
  return undefined;
}
function verifyWebLibrary(row,expected,vols) {
  const actual=discover([row],[],vols)[0];
  const wanted=new Set(expected.map(normalizeRoot));
  const seen=new Set(actual?.paths.map(normalizeRoot));
  if (!wanted.size || !actual || actual.unresolved.length || seen.size!==wanted.size || [...wanted].some(p=>!seen.has(p))) {
    throw new Error('影视目录与已保存的媒体库不一致，请重新登录并读取');
  }
}
module.exports={repairLegacyGroups,joinedTeamPath,readRows,splitFolders,discover,sources,matchLibrary,dbPaths,verifyWebLibrary};
