// 隔离测试：独立配置、端口、素材与输出。绝不复用或删除项目中的已有封面。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const gen = require('../backend/lib/covergen');
const sharp = require('../backend/node_modules/sharp');
const writer = require('../backend/lib/writer');
const scanner = require('../backend/lib/scanner');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'cover-test-'));
const files = (...parts)=>path.join(tmp,...parts);
const samples = name=>path.resolve(__dirname,'../backend/samples',name+'.jpg');
const delay = ms=>new Promise(r=>setTimeout(r,ms));
function fixtures() {
  const roots=['欧美科幻电影合集','电视剧','空白'].map(name=>files(name));
  roots.forEach(d=>fs.mkdirSync(d));
  for(let i=0;i<12;i++) {
    fs.writeFileSync(path.join(roots[0],i+'.mp4'),'');
    fs.copyFileSync(samples(i),path.join(roots[0],i+'-poster.jpg'));
  }
  fs.copyFileSync(samples('backdrop'),path.join(roots[0],'0-fanart.jpg'));
  for (const i of [1,2]) fs.copyFileSync(samples('scene-'+i),path.join(roots[0],i+'-backdrop.jpg'));
  for(let i=0;i<3;i++) {
    const d=path.join(roots[1],String(i));fs.mkdirSync(d);
    fs.writeFileSync(path.join(d,'s01e01.mkv'),'');
    fs.copyFileSync(samples(0),path.join(d,'folder.jpg'));
  }
  fs.writeFileSync(path.join(roots[2],'sample.mp4'),'');
  return roots;
}
async function images(roots) {
  assert.equal(gen.normalizeStyle('film'),'filmstrip');
  assert.equal(gen.normalizeStyle('split'),'diagonal');
  const lib=scanner.scanLibrary(roots[0]);
  assert.equal(lib.items.length,12);assert.ok(lib.items.find(x=>x.backdropPath));
  for(const style of gen.STYLES) {
    const enc=await gen.renderCover(lib,{style,enName:'SCIENCE FICTION',color:'#205872'},'png');
    const meta=await sharp(enc.buffer).metadata();
    assert.deepEqual([meta.width,meta.height,meta.format,enc.style],[1920,1080,'png',style]);
  }
  const single=scanner.scanLibrary(roots[1]);
  const jpg=await gen.renderCover(single,{style:'grid',font:'serif',background:'solid'},'jpg');
  assert.equal(jpg.style,'cards');assert.equal((await sharp(jpg.buffer).metadata()).format,'jpeg');
  const empty=await gen.renderCover(scanner.scanLibrary(roots[2]),{style:'mosaic'});
  assert.equal(empty.style,'center');
  const gif=await gen.renderCover(lib,{style:'cards'},'gif');
  const m=await sharp(gif.buffer).metadata();assert.deepEqual([m.width,m.height,m.pages],[960,540,24]);
  console.log(`PASS ${gen.STYLES.length} 模板、长标题、横图、重复/空素材、PNG/JPG/24帧 GIF`);
  return {gif,jpg};
}
async function database({gif,jpg}) {
  const python=process.env.TEST_PYTHON||writer.findPython();
  const dbPath=files('test.db'), imgRoot=files('img');
  const run=s=>execFileSync(python,['-c','import sqlite3,sys\nc=sqlite3.connect(sys.argv[1])\n'+s+'\nc.commit()\nc.close()',dbPath],{encoding:'utf8'});
  run(`c.execute('CREATE TABLE item(guid TEXT, title TEXT, type TEXT, path TEXT, posters TEXT, poster_width INTEGER, poster_height INTEGER, poster_type INTEGER)')
c.execute("INSERT INTO item VALUES('12345678','Movies','MediaDB','path','/original.png',0,0,7)")`);
  const opts={python,dbPath,imgRoot,guid:'12345678'};
  const old=await writer.writeMediaDbPoster({...opts,cover:gif.buffer,ext:'gif'});
  assert.equal(run(`print(c.execute('SELECT poster_width,poster_height,poster_type FROM item').fetchone())`).trim(),'(960, 540, 7)');
  run(`c.execute("CREATE TRIGGER reject_update BEFORE UPDATE ON item BEGIN SELECT RAISE(ABORT,'denied'); END")`);
  await assert.rejects(writer.writeMediaDbPoster({...opts,cover:jpg.buffer,ext:'jpg'}),/数据库更新失败/);
  assert(fs.existsSync(old.absPath));assert.equal(writer.listMediaDbs(dbPath,python)[0].posters,old.relPath);
  run(`c.execute('DROP TRIGGER reject_update')`);
  const fresh=await writer.writeMediaDbPoster({...opts,cover:jpg.buffer,ext:'jpg'});
  assert(fs.existsSync(fresh.absPath));assert(!fs.existsSync(old.absPath));
  console.log('PASS 临时 SQLite 提交、失败回滚、旧图保留和尺寸校验');
}
async function service(roots) {
  // 测试服务只能读取临时数据库，写入时强制指定隔离的图片目录和 Python。
  const python=process.env.TEST_PYTHON||writer.findPython();
  const server=spawn(process.execPath,['-e',`
    const folders=require('./lib/library-paths');
    const migrate=folders.repairLegacyGroups;
    folders.repairLegacyGroups=(cfg,changes)=>migrate(cfg,changes,[process.env.TEST_VOLUME]);
    const writer=require('./lib/writer');
    const list=writer.listMediaDbs, write=writer.writeMediaDbPoster;
    writer.listMediaDbs=()=>list(process.env.TEST_DB,process.env.TEST_PYTHON);
    writer.writeMediaDbPoster=opts=>write({...opts,dbPath:process.env.TEST_DB,python:process.env.TEST_PYTHON,imgRoot:process.env.TEST_IMG});
    require('./server');
  `],{cwd:path.resolve(__dirname,'../backend'),
    env:{...process.env,PORT:'0',GATEWAY_PREFIX:'/app/media-cover',TRIM_APPDEST:'',SOCKET_PATH:'',TRIM_MEDIA_DATA:tmp,TRIM_PKGETC:tmp,TRIM_PKGVAR:tmp,
      TEST_VOLUME:files('vol1').replace(/\\/g,'/'),TEST_DB:files('apply.db'),TEST_IMG:files('meta','img'),TEST_PYTHON:python,PYTHONUTF8:'1'},stdio:['ignore','pipe','inherit']});
  try {
    const [chunk]=await once(server.stdout,'data',{signal:AbortSignal.timeout(6000)});
    const url=chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+\/app\/media-cover\//)[0]+'api/';
    const request=(endpoint,data)=>fetch(url+endpoint,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
    const api=async(endpoint,data)=>{const j=await (await request(endpoint,data)).json();assert.ok(j.ok,j.error);return j.data;};
    const settings={style:'cards',zhName:'影片精选',color:'#283965',font:'serif'};
    await api('config',{autoWrite:false,mediaDirs:roots,mediaPass:'mock-only',libraryOptions:{[roots[0]]:settings},outputFormat:'jpg'});
    const cfg=await api('config');assert(!('mediaPass' in cfg.cfg));assert(cfg.hasPassword);
    const version=require('../backend/package.json').version;
    assert.equal(cfg.version,version);assert.equal((await api('status')).version,version);
    assert((await api('status')).log.some(line=>line.includes(`v${version} · 服务已启动`)));
    const scan=await api('scan',{});assert.equal(scan.libraries.length,3);
    const preview=await request('preview',{root:roots[0],options:settings,format:'jpg'});
    assert.equal(preview.status,200);assert(!fs.existsSync(files('covers')));
    await api('run',{root:roots[0]});
    for(let i=0;i<100;i++){if(!(await api('status')).running)break;await delay(200);}
    const result=(await api('status')).lastResult;
    assert((await api('status')).log.some(line=>line.includes(`v${version} · 生成封面`)));
    assert.deepEqual([result.libraries,result.banners,result.updates,result.errors],[1,1,0,[]]);
    const saved=fs.readFileSync(files('covers',path.basename(roots[0])+'.jpg'));
    assert(saved.equals(Buffer.from(await preview.arrayBuffer())));
    console.log('PASS 脱敏、扫描、预览不落盘、单库生成、关闭写入、预览与输出一致');
    const waitDone=async()=>{
      for(let i=0;i<180;i++) {
        const status=await api('status');
        if(!status.running) return status.lastResult;
        await delay(150);
      }
      throw new Error('批量生成超时');
    };
    for (const invalid of [{roots:[]},{roots:[roots[1],files('unknown')]},{roots:null},{roots:[],all:true},{all:false},{roots:[roots[0]],autoWrite:true}]) {
      assert.equal((await (await request('run',invalid)).json()).ok,false);
    }
    const pair=await api('run',{roots:[roots[0],roots[1],roots[0]],design:{style:'diagonal',zhName:'拒绝覆盖'}});
    assert.equal(pair.count,2);
    const selected=await waitDone();
    assert.deepEqual(selected.entries.map(e=>e.root),roots.slice(0,2));
    assert(selected.entries.every(e=>e.style==='diagonal' && e.status==='generated'));
    for (const item of selected.entries) {
      const thumb=await request('thumb/'+item.thumb);
      assert.equal(thumb.status,200);
      const expected=await sharp(item.output).resize(288,162).jpeg({quality:82}).toBuffer();
      assert(expected.equals(Buffer.from(await thumb.arrayBuffer())));
    }
    assert(!fs.existsSync(files('covers','空白.jpg')));
    assert.equal((await api('config')).cfg.libraryOptions[roots[0]].style,'cards');
    const full=await api('run',{all:true});assert.equal(full.count,3);
    const all=await waitDone();
    assert.deepEqual(all.entries.map(e=>e.root),roots);
    assert.equal(all.banners,3);assert.equal(all.entries[0].style,'cards');
    assert(saved.equals(fs.readFileSync(all.entries[0].output)));
    const missing=files('不存在');
    await api('config',{mediaDirs:[missing,...roots]});
    await api('run',{roots:[missing,roots[1]]});
    const partial=await waitDone();
    assert.deepEqual(partial.entries.map(e=>e.status),['failed','generated']);
    const history=await api('history');assert.equal(history.total,4);
    assert.equal(history.items[0].errorCount,1);
    await api('history/clear',{});assert.equal((await api('history')).total,0);
    await api('config',{watchEnabled:true,watchIntervalMin:5,enabled:true});
    assert.equal((await api('status')).watcher.intervalSec,300);
    await api('config',{watchEnabled:false,enabled:false});
    assert.equal((await api('status')).watcher.running,false);
    console.log('PASS 旧样式兼容、历史记录、监听和定时开关');
    // 旧页面仍可能发来已移除的开关。PNG 始终输出静态高清图。
    await api('config',{animated:true,outputFormat:'png'});
    assert(!Object.hasOwn((await api('config')).cfg,'animated'));
    const png=await request('preview',{root:roots[0],format:'png',options:{...settings,animated:true}});
    const bytes=Buffer.from(await png.arrayBuffer());
    const header=await sharp(bytes).metadata();
    assert.deepEqual([header.width,header.height,header.format],[1920,1080,'png']);
    for(let i=8;i<bytes.length;i+=bytes.readUInt32BE(i)+12) assert.notEqual(bytes.toString('ascii',i+4,i+8),'acTL');
    await api('run',{roots:[roots[0]]});
    const pngResult=await waitDone();assert.equal(pngResult.entries[0].status,'generated');
    assert(fs.readFileSync(pngResult.entries[0].output).equals(bytes));
    await api('config',{outputFormat:'jpg'});
    console.log('PASS 旧开关无效，静态高清 PNG 预览与落盘一致');
    const {discover,matchLibrary}=require('../backend/lib/library-paths');
    const vol=files('vol1').replace(/\\/g,'/');
    const categories=[['A 一','B','C'],['D','E'],['F','G','H']];
    const rows=categories.map((parts,i)=>({name:`示例库${i}`,text:parts.map(n=>`团队文件/demo/${n}/`).join(i?'\n':'')}));
    for (const [i,n] of categories.flat().entries()) {
      const dir=vol+'/@team/demo/'+n;
      fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(dir+'/movie.strm','');fs.copyFileSync(samples(i),dir+'/movie-poster.jpg');
    }
    const grouped=discover(rows,[],[vol]);assert.deepEqual(grouped.map(l=>l.paths.length),[3,2,3]);
    assert(grouped.every(l=>!l.unresolved.length));
    const db={title:grouped[0].name,path:JSON.stringify(grouped[0].paths.slice(1))};
    assert.equal(matchLibrary([db],grouped[0],db.title),db);
    assert.throws(()=>matchLibrary([db,{...db,title:'重复'}],grouped[0],db.title));
    const duplicate=files('vol2').replace(/\\/g,'/');fs.mkdirSync(duplicate+'/demo/B',{recursive:true});
    assert.equal(discover(rows,[],[vol,duplicate])[0].unresolved.length,1);
    assert.equal(discover(rows,[db],[vol,duplicate])[0].unresolved.length,0);
    const {repairLegacyGroups}=require('../backend/lib/library-paths');
    const old='/demo/'+categories[0].join('/团队文件/demo/');
    const legacy={mediaDirs:[roots[1],old],mediaNames:{[old]:'示例库0'},libraryOptions:{[old]:{style:'filmstrip'}},mediaSources:{}};
    const fixed=repairLegacyGroups(legacy,[],[vol]);
    assert.deepEqual(fixed.mediaDirs,[roots[1],grouped[0].path]);
    assert.deepEqual(fixed.mediaSources[grouped[0].path],grouped[0].paths);
    assert.equal(fixed.libraryOptions[grouped[0].path].style,'filmstrip');
    assert.deepEqual(repairLegacyGroups(fixed,[],[vol]),fixed);
    assert.deepEqual(repairLegacyGroups(legacy,[],[vol,duplicate]),legacy);
    assert.deepEqual(repairLegacyGroups(legacy,[],[]),legacy);
    assert.deepEqual(repairLegacyGroups({...legacy,mediaDirs:[grouped[0].path,old]},[],[vol]).mediaDirs,[grouped[0].path,old]);
    const mediaDirs=grouped.map(l=>l.path);
    const mediaNames=Object.fromEntries(grouped.map(l=>[l.path,l.name]));
    const mediaSources=Object.fromEntries(grouped.map(l=>[l.path,l.paths]));
    await api('config',{mediaDirs,mediaNames,mediaSources,style:'cards'});
    const counts=await api('scan',{});
    assert.deepEqual(counts.libraries.map(l=>l.posterCount),[3,2,3]);
    assert.equal((await (await request('run',{roots:[grouped[0].paths[1]]})).json()).ok,false);
    const singlePreview=await request('preview',{root:mediaDirs[0],sources:[mediaDirs[0]],format:'jpg',options:{style:'triptych'}});
    const mergedPreview=await request('preview',{root:mediaDirs[0],format:'jpg',options:{style:'triptych'}});
    assert.equal(mergedPreview.status,200);assert(!Buffer.from(await singlePreview.arrayBuffer()).equals(Buffer.from(await mergedPreview.arrayBuffer())));
    await api('run',{all:true});const batch=await waitDone();assert.equal(batch.banners,3);assert.equal(batch.errors.length,0);
    assert.deepEqual(batch.entries.map(e=>path.basename(e.output)),grouped.map(l=>l.name+'.jpg'));
    // 三个多目录库、一个单目录库。校验实际提交的路径、图片字节及未选库。
    const {verifyWebLibrary,dbPaths}=require('../backend/lib/library-paths');
    verifyWebLibrary(rows[0],grouped[0].paths.slice().reverse(),[vol]);
    assert.throws(()=>verifyWebLibrary(rows[0],grouped[0].paths.slice(1),[vol]));
    assert.throws(()=>verifyWebLibrary(rows[0],grouped[0].paths,[vol,duplicate]));
    const paths=grouped[0].paths;
    for (const sep of [',',' | ','\n',';','||','\t','\0']) {
      assert.deepEqual(dbPaths(paths.join(sep)),paths.map(p=>path.normalize(p)));
    }
    assert.deepEqual(dbPaths('/vol1/Some, Film; HD'),[path.normalize('/vol1/Some, Film; HD')]);
    assert.throws(()=>matchLibrary([{title:db.title,path:'virtual:one'}],grouped[0],db.title),{code:'VERIFY_LIBRARY_ON_WEB'});
    assert.throws(()=>matchLibrary([{title:'Other',path:paths[0]}],grouped[0],db.title),/其他媒体库/);
    const allRoots=[...mediaDirs,roots[1]];
    const names=[...grouped.map(l=>l.name),path.basename(roots[1])];
    const formats=[paths.join(','),grouped[1].paths.join('|'),JSON.stringify({folders:grouped[2].paths.map(Path=>({Path}))}),roots[1]];
    const records=names.map((title,i)=>['guid-'+i,title,'MediaDB',formats[i],'/before.png']);
    records.push(['unselected','Unselected','MediaDB',files('other'),'/original.png']);
    execFileSync(python,['-c',`import sqlite3,json,sys
with sqlite3.connect(sys.argv[1]) as db:
 db.execute('CREATE TABLE item(guid TEXT, title TEXT, type TEXT, path TEXT, posters TEXT)')
 db.executemany('INSERT INTO item VALUES(?,?,?,?,?)',json.loads(sys.stdin.buffer.read()))`,files('apply.db')],{input:JSON.stringify(records)});
    // 从旧版原始文件开始，验证无需重新登录或手动重填就能扫描、预览并写入。
    const oldConfig={...legacy,mediaDirs:[old,...allRoots.slice(1)],mediaNames:{...legacy.mediaNames,
      [mediaDirs[1]]:names[1],[mediaDirs[2]]:names[2]},mediaSources:{[mediaDirs[1]]:grouped[1].paths,[mediaDirs[2]]:grouped[2].paths},
      metaDir:files('meta'),autoWrite:true,outputFormat:'jpg'};
    fs.writeFileSync(files('config.json'),JSON.stringify(oldConfig));
    const migrated=await api('config');assert.equal(migrated.repaired[0].count,3);
    assert.deepEqual(migrated.cfg.mediaDirs,allRoots);
    assert.equal(migrated.cfg.libraryOptions[mediaDirs[0]].style,'filmstrip');
    assert.deepEqual(JSON.parse(fs.readFileSync(files('config.json'),'utf8')),oldConfig);
    const rescanned=await api('scan',{});assert.equal(rescanned.libraries[0].itemCount,3);
    assert.equal((await request('preview',{root:mediaDirs[0],format:'jpg'})).status,200);
    await api('run',{all:true,autoWrite:true});const written=await waitDone();
    assert.deepEqual([written.banners,written.updates,written.pending,written.errors],[4,0,4,[]]);
    assert.equal(written.entries[0].style,'filmstrip');
    await api('config',{autoWrite:false});
    const persisted=JSON.parse(fs.readFileSync(files('config.json'),'utf8'));
    assert.deepEqual(persisted.mediaSources[mediaDirs[0]],grouped[0].paths);
    assert(!JSON.stringify(persisted).includes(old));assert.equal((await api('config')).repaired.length,0);
    console.log('PASS 旧拼接目录修复、保留库名和样式、只读加载、保存后重读、歧义保护');
    const updated=writer.listMediaDbs(files('apply.db'),python);
    for(const [i,entry] of written.entries.entries()) {
      const poster=updated.find(d=>d.guid==='guid-'+i).posters;
      assert.equal(entry.status,'pending');assert.match(entry.note,/自定义/);
      assert(fs.readFileSync(files('meta','img',poster)).equals(fs.readFileSync(entry.output)));
    }
    assert.equal(updated.find(d=>d.guid==='unselected').posters,'/original.png');
    console.log('PASS 三个多目录库和一个单目录库均实际写入临时 SQLite，验证每个 GUID 对应图片，未选库不变');
    await api('config',{autoWrite:false,mediaDirs,mediaSources:{...mediaSources,[mediaDirs[0]]:[mediaDirs[0],missing]}});
    const incomplete=await api('scan',{});assert.equal(incomplete.libraries[0].itemCount,1);assert.deepEqual(incomplete.libraries[0].unavailable,[missing]);
    console.log('PASS 多目录和 STRM、重名保护、预览缓存、8 个目录合成 3 张封面、缺失目录隔离');
    console.log('PASS 批量范围、去重、非法范围拦截、统一样式不改原配置、全部生成与失败隔离');
  } finally {server.kill();}
}
(async()=>{
  const roots=fixtures();
  try {
    const covers=await images(roots);await database(covers);await service(roots);
  } finally {
    const resolved=fs.realpathSync(tmp);
    if(path.dirname(resolved)===fs.realpathSync(os.tmpdir()) && path.basename(resolved)===path.basename(tmp) && /^cover-test-\w{6}$/.test(path.basename(tmp))) {
      fs.rmSync(resolved,{recursive:true,force:true});
    }
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
