// 使用浏览器和本机模拟影视页面测试自定义封面，不访问真实媒体库。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const http=require('node:http'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const backend=path.resolve(__dirname,'../backend');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cover-web-'));
const dirs=['A','B','C'].map(n=>path.join(root,n).replace(/\\/g,'/'));
for(const [i,dir] of dirs.entries()) {
  fs.mkdirSync(dir);fs.writeFileSync(dir+'/movie.strm','');
  fs.copyFileSync(path.join(backend,'samples',i+'.jpg'),dir+'/movie-poster.jpg');
}
const sharp=require('../backend/node_modules/sharp');
const poster='/aa/bb/upload_poster_mock_12345678.jpg';
let homeLoads=0;
let mode='ok',custom=false,logins=0,opens=0,wrong=0,commits=0,bytes;
const web=http.createServer((req,res)=>{
  res.setHeader('content-type','text/html;charset=utf-8');
  if(req.url==='/') {logins++;return res.end('<input type="text"><input type="password"><button onclick="document.querySelector(\'input[type=password]\').hidden=true">登录</button>');}
  if(req.url==='/wrong') {wrong++;return res.end('bad');}
  if(req.url.startsWith('/commit/')) {
    commits++;custom=mode!=='reject' && req.url==='/commit/true';
    const data=[];req.on('data',chunk=>data.push(chunk));
    req.on('end',()=>{if(data.length) bytes=Buffer.concat(data);res.end('ok')});return;
  }
  if(req.url==='/v/settings/library') {
    opens++;
    const paths=mode==='wrong'?dirs.slice(1):dirs.slice().reverse();
    const row=`<tr><td>示例影视</td><td>${paths.join('<br>')}</td><td><button aria-haspopup="true" onclick="edit.hidden=false">更多</button></td></tr>`;
    return res.end(`<style>.library-card-root { width:220px;height:130px } section {display:flex;gap:12px} article{text-align:center}</style>
      <button aria-haspopup="true" onclick="fetch('/wrong')">无关菜单</button><table>${row}${mode==='duplicate'?row:''}</table>
      <button id="edit" hidden onclick="choose.hidden=false">编辑封面</button>
      <div id="choose" role="dialog" hidden>编辑媒体库封面<section>
      <article><div class="library-card-root inset-0" onclick="fetch('/wrong')">默认预览</div>
      <label class="semi-radio"><input type="radio" name="type" ${custom?'':'checked'}>默认</label></article>
      <article><div class="library-card-root inset-0" onclick="upload.click()"><img src="${mode==='upload'&&!bytes?'/upload_poster_old.jpg':poster}"></div>
      <label class="semi-radio" ${mode==='ignore'?'onclick="return false"':''}><input id="choice" type="radio" name="type" ${custom?'checked':''}><span>自定义</span></label></article></section>
      <input hidden type="file" id="upload" onchange="setTimeout(()=>crop.hidden=false,${mode==='scheduled'?2500:0})">
      <button onclick="commit()">确定</button></div>
      <div role="dialog" id="crop" hidden><button onclick="cropped=true;crop.hidden=true;document.querySelector('input[type=radio]').checked=true">保存</button></div>
      <script>
        let cropped=false;
        async function commit(){
          if(upload.files.length && !cropped)return fetch('/wrong');
          await fetch('/commit/'+choice.checked,{method:'POST',body:upload.files[0]});
          if(!${mode==='scheduled'})choose.hidden=true;
        }
      </script>`);
  }
  if(req.url===poster || req.url==='/upload_poster_renamed.webp') {
    const src=fs.readFileSync(path.join(root,'covers',fs.existsSync(path.join(root,'animated'))?'示例影视.gif':'示例影视.jpg'));
    res.setHeader('content-type',src[0]===71?'image/gif':'image/jpeg');
    if(mode==='broken') return res.end('bad');
    if(mode==='badPixels' || (mode==='late' && homeLoads===1)) return res.end(fs.readFileSync(path.join(backend,'samples','backdrop.jpg')));
    if(mode==='thumb') {res.setHeader('content-type','image/jpeg');sharp(src).resize(480,270).jpeg().pipe(res);return;}
    return res.end(src);
  }
  if(req.url==='/v') homeLoads++;
  if(req.url==='/v' && mode==='blob') return res.end(`<div class="library-card-root"><span class="card-title">示例影视</span><img id="image"></div><script>fetch('${poster}').then(r=>r.blob()).then(b=>image.src=URL.createObjectURL(b))</script>`);
  if(req.url==='/v' && mode==='rename') return res.end(`<div class="library-card-root"><strong>示例影视</strong><img src="/upload_poster_renamed.webp"></div>`);
  if(req.url==='/v' && ['recover','scheduled'].includes(mode) && !bytes) return res.end(`<div class="library-card-root"><strong>示例影视</strong><img src="/old.jpg"></div>`);
  if(req.url==='/old.jpg') {res.setHeader('content-type','image/jpeg');return res.end(fs.readFileSync(path.join(backend,'samples','backdrop.jpg')));}
  if(req.url==='/v') return res.end(`<div class="library-card-root"><strong>示例影视</strong><img src="${custom?(mode==='stale'?'/upload_poster_old.jpg':poster):'/default.jpg'}"></div>`);
  res.end('');
});
(async()=>{let server;
try {
  web.listen(0,'127.0.0.1');await once(web,'listening');
  const env={...process.env,PORT:'0',GATEWAY_PREFIX:'/app/media-cover',TRIM_PKGETC:root,TRIM_PKGVAR:root,TRIM_MEDIA_DATA:root,TRIM_APPDEST:'',SOCKET_PATH:'',TEST_DIRS:JSON.stringify(dirs),TEST_POSTER:poster};
  server=spawn(process.execPath,['-e',`
    const pw=require('playwright');const launch=pw.chromium.launch.bind(pw.chromium);
    pw.chromium.launch=async options=>{
      if(require('fs').existsSync(process.env.TRIM_PKGVAR+'/missing')) throw Error("Executable doesn't exist");
      const browser=await launch({...options,executablePath:process.env.TEST_CHROME||undefined});
      const make=browser.newPage.bind(browser);
      browser.newPage=async opts=>{
        const page=await make(opts);const wait=page.waitForTimeout.bind(page);
        page.waitForTimeout=ms=>wait(Math.min(100,ms));return page;
      };return browser;
    };
    const writer=require('./lib/writer'),fs=require('fs');
    writer.listMediaDbs=()=>[{guid:'mock',title:'示例影视',path:fs.existsSync(process.env.TRIM_PKGVAR+'/fallback')?'opaque:array':process.env.TEST_DIRS}];
    writer.writeMediaDbPoster=async()=>({dbUpdated:true,relPath:process.env.TEST_POSTER});
    require('./server');`],{env,cwd:backend,stdio:['ignore','pipe','inherit']});
  const [chunk]=await once(server.stdout,'data',{signal:AbortSignal.timeout(8000)});
  const url=chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+\/app\/media-cover\//)[0]+'api/';
  const api=async(endpoint,data)=>{
    const j=await (await fetch(url+endpoint,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})).json();
    assert.ok(j.ok,j.error);return j.data;
  };
  await api('config',{mediaWebUrl:'http://127.0.0.1:'+web.address().port,mediaDirs:[dirs[0]],mediaSources:{[dirs[0]]:dirs},mediaNames:{[dirs[0]]:'示例影视'},autoWrite:false,mediaUser:'dummy',mediaPass:'mock-only',metaDir:root,outputFormat:'jpg'});
  async function run(status,autoWrite=true) {
    await api('run',{all:true,autoWrite});
    for(let i=0;i<190;i++) {
      const st=await api('status');
      if(!st.running){
        const r=st.lastResult;
        assert.equal(r.entries[0].status,status,JSON.stringify(r.entries));
        assert.equal(r.updates,Number(status==='applied'));assert.equal(r.pending,Number(status==='pending'));
        assert.equal(wrong,0);return r.entries[0];
      }
      await new Promise(r=>setTimeout(r,200));
    }
    throw Error('timeout');
  }
  await run('generated',false);assert.equal(logins,0);
  await api('config',{autoWrite:true});
  await api('config',{mediaPass:''});assert.match((await run('pending')).note,/自定义/);
  await api('config',{mediaPass:'mock-only'});
  fs.writeFileSync(path.join(root,'missing'),'');
  assert.match((await run('pending')).note,/Chromium/);assert.equal(logins,0);
  fs.unlinkSync(path.join(root,'missing'));
  await run('applied');assert(custom);assert.equal(opens,2);assert.equal(commits,1);
  await run('applied');assert.equal(opens,2);assert.equal(commits,1);assert(!bytes);
  console.log('PASS 仅生成不登录，首次启用自定义并重新打开，重复应用不提交或上传');
  custom=false;mode='ignore';assert.match((await run('failed')).error,/未能选中/);assert.equal(commits,1);
  mode='reject';assert.match((await run('failed')).error,/未保存/);assert.equal(commits,2);assert(!custom);
  mode='ok';await run('applied');assert(custom);assert(!bytes);
  mode='rename';await run('applied');assert(custom);assert(!bytes);
  mode='blob';await run('applied');assert(!bytes);
  mode='recover';const repaired=await run('applied');assert(bytes.equals(fs.readFileSync(repaired.output)));assert.equal(commits,4);
  mode='stale';await run('failed');assert.equal(commits,5);
  console.log('PASS 单选与保存失败保护、改名和 blob、旧图补传成功、补传仍未生效只报一次失败');
  mode='badPixels';await run('failed');mode='broken';await run('failed');assert.equal(commits,7);
  mode='late';homeLoads=0;await run('applied');assert.equal(homeLoads,2);assert.equal(commits,7);
  mode='thumb';await run('applied');
  fs.writeFileSync(path.join(root,'animated'),'');await api('config',{outputFormat:'gif'});
  assert.match((await run('pending')).note,/静态图/);
  mode='ok';await run('applied');
  fs.unlinkSync(path.join(root,'animated'));await api('config',{outputFormat:'jpg'});
  console.log('PASS 同名旧图、损坏响应、延迟更新、转码缩略图、动画被静态化与 GIF 原图');
  fs.writeFileSync(path.join(root,'fallback'),'');
  bytes=null;custom=false;mode='upload';const entry=await run('applied');assert(custom);assert.ok(bytes.equals(fs.readFileSync(entry.output)));
  for(mode of ['wrong','duplicate']) {
    const failed=await run('failed');assert.match(failed.error,mode==='wrong'?/不一致/:/同名/);
  }
  assert.equal(commits,8);console.log('PASS 网页上传到正确卡片，裁剪后重选，拦截目录不一致和重名');
  // 走实际 cron 回调。裁剪框延迟出现，服务器已保存但编辑弹窗没有关闭。
  fs.unlinkSync(path.join(root,'fallback'));
  mode='scheduled';bytes=null;custom=true;
  await api('config',{enabled:true,cron:'* * * * * *'});
  const until=Date.now()+30000;
  let started=false,scheduled;
  while(Date.now()<until) {
    const st=await api('status');
    if(st.running && !started) {
      started=true;
      await api('config',{enabled:false});
    }
    if(!st.running && st.lastResult?.trigger==='scheduled') {scheduled=st.lastResult;break;}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(scheduled?.updates,1,JSON.stringify(scheduled?.entries));
  assert.equal(scheduled.pending,0);assert.equal(commits,9);assert.equal(wrong,0);
  assert(bytes.equals(fs.readFileSync(scheduled.entries[0].output)));
  console.log('PASS 定时触发、慢裁剪、提交后弹窗未关闭，首页独立核验成功且未重复上传');
} finally {
  if(server && server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  web.close();
  if(path.dirname(root)===os.tmpdir() && /^cover-web-\w{6}$/.test(path.basename(root))) fs.rmSync(root,{recursive:true,force:true});
}
})().catch(err=>{console.error(err);process.exitCode=1;});
