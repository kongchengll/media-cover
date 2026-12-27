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
  run(`c.execute('CREATE TABLE item(guid TEXT, title TEXT, type TEXT, path TEXT, posters TEXT, poster_width INTEGER, poster_height INTEGER)')
c.execute("INSERT INTO item VALUES('12345678','Movies','MediaDB','path','/original.png',0,0)")`);
  const opts={python,dbPath,imgRoot,guid:'12345678'};
  const old=await writer.writeMediaDbPoster({...opts,cover:gif.buffer,ext:'gif'});
  assert.equal(run(`print(c.execute('SELECT poster_width,poster_height FROM item').fetchone())`).trim(),'(960, 540)');
  run(`c.execute("CREATE TRIGGER reject_update BEFORE UPDATE ON item BEGIN SELECT RAISE(ABORT,'denied'); END")`);
  await assert.rejects(writer.writeMediaDbPoster({...opts,cover:jpg.buffer,ext:'jpg'}),/数据库更新失败/);
  assert(fs.existsSync(old.absPath));assert.equal(writer.listMediaDbs(dbPath,python)[0].posters,old.relPath);
  run(`c.execute('DROP TRIGGER reject_update')`);
  const fresh=await writer.writeMediaDbPoster({...opts,cover:jpg.buffer,ext:'jpg'});
  assert(fs.existsSync(fresh.absPath));assert(!fs.existsSync(old.absPath));
  console.log('PASS 临时 SQLite 提交、失败回滚、旧图保留和尺寸校验');
}
async function service(roots) {
  const server=spawn(process.execPath,[path.resolve(__dirname,'../backend/server.js')],{
    env:{...process.env,PORT:'0',GATEWAY_PREFIX:'/app/media-cover',TRIM_APPDEST:'',SOCKET_PATH:'',TRIM_MEDIA_DATA:tmp,TRIM_PKGETC:tmp,TRIM_PKGVAR:tmp},stdio:['ignore','pipe','inherit']});
  try {
    const [chunk]=await once(server.stdout,'data',{signal:AbortSignal.timeout(6000)});
    const url=chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+\/app\/media-cover\//)[0]+'api/';
    const request=(endpoint,data)=>fetch(url+endpoint,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
    const api=async(endpoint,data)=>{const j=await (await request(endpoint,data)).json();assert.ok(j.ok,j.error);return j.data;};
    const settings={style:'cards',zhName:'影片精选',color:'#283965',font:'serif'};
    await api('config',{autoWrite:false,mediaDirs:roots,mediaPass:'mock-only',libraryOptions:{[roots[0]]:settings},outputFormat:'jpg'});
    const cfg=await api('config');assert(!('mediaPass' in cfg.cfg));assert(cfg.hasPassword);
    const scan=await api('scan',{});assert.equal(scan.libraries.length,3);
    const preview=await request('preview',{root:roots[0],options:settings,format:'jpg'});
    assert.equal(preview.status,200);assert(!fs.existsSync(files('covers')));
    await api('run',{root:roots[0]});
    for(let i=0;i<100;i++){if(!(await api('status')).running)break;await delay(200);}
    const result=(await api('status')).lastResult;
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
