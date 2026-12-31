// 不缩短浏览器计时，验证整批共用首页，且只对连续显示旧图的库补传。
const path=require('node:path'),fs=require('node:fs');
const http=require('node:http'),assert=require('node:assert/strict');
const {once}=require('node:events');
const {chromium}=require('../backend/node_modules/playwright');
const {createCoverSession}=require('../backend/lib/uiupdater');
const names=['电影','电视剧','动漫','测试节目'];
const dirs=['frontend','backend','scripts','media-cover'].map(name=>path.resolve(__dirname,'..',name).replace(/\\/g,'/'));
const files=names.map((_,i)=>path.resolve(__dirname,'../backend/samples',i===0?'backdrop.jpg':i===1?'scene-1.jpg':i===2?'scene-2.jpg':'3.jpg'));
const images=files.map(file=>fs.readFileSync(file));
const stale=new Set(),uploads=[];
let logins=0,loads=0,moved=false,settings=0,missOnce=false,activated=false,commits=0;
let slow=false,lateReads=0;
const notices=[];
const web=http.createServer((req,res)=>{
  res.setHeader('content-type','text/html;charset=utf-8');
  if(req.url==='/') {
    logins++;
    return res.end(`<input type="text"><input type="password"><button onclick="document.querySelector('input[type=password]').hidden=true">登录</button>`);
  }
  if(req.url==='/activate/3') {
    commits++;activated=true;stale.delete(3);return res.end('ok');
  }
  if(req.url==='/v/settings/library') {
    settings++;
    if(missOnce) {
      const rows=names.map((name,i)=>`<tr><td>${name}</td><td>${dirs[i]}</td><td><button aria-haspopup="true" onclick="window.index=${i};edit.hidden=false">更多</button></td></tr>`).join('');
      return res.end(`<div style="height:1300px"></div><table>${rows}</table><button id="edit" hidden onclick="${settings===1?'':'dlg.hidden=false'}">编辑封面</button>
        <section class="semi-modal-content" id="dlg" hidden>编辑媒体库封面
        <label><input type="radio" name="kind" ${activated?'':'checked'}>默认</label>
        <label><input type="radio" id="choice" name="kind" ${activated?'checked':''}>自定义</label>
        <button onclick="commit()">确定</button></section>
        <script>async function commit(){if(choice.checked)await fetch('/activate/'+window.index,{method:'POST'});dlg.hidden=true}</script>`);
    }
    const rows=names.map((name,i)=>`<tr><td>${name}</td><td id="dir${i}">${dirs[i]}</td><td><button aria-haspopup="true" onclick="window.index=${i};edit.hidden=false">更多</button></td></tr>`).join('');
    return res.end(`<table>${rows}</table><button id="edit" hidden onclick="dlg.hidden=false">编辑封面</button>
      <div id="dlg" role="dialog" hidden>编辑媒体库封面
      <div class="library-card-root" style="width:220px;height:130px" onclick="if(!slow || window.index!==2 || taps++>0)upload.click()"></div>
      <label><input type="radio" checked>自定义</label>
      <input id="upload" type="file" hidden onchange="crop.hidden=false"><button onclick="commit()">确定</button></div>
      <div id="crop" role="dialog" hidden><button onclick="crop.hidden=true">保存</button></div>
      <script>
        const slow=${slow};let taps=0;
        if(slow) {
          // 同一个库在表格渲染过程中改变目录展示顺序。
          let reads=0;
          const paths=[dir1.textContent,dir0.textContent];
          Object.defineProperty(dir1,'innerText',{get(){return (++reads%2 ? paths : paths.slice().reverse()).join('\\n')}});
        }
        if(${moved}) {
          let reads=0;
          Object.defineProperty(dir2,'innerText',{get(){return ++reads===1 ? dir2.textContent : dir0.textContent}});
        }
        async function commit(){await fetch('/upload/'+window.index,{method:'POST',body:upload.files[0]});dlg.hidden=true}
      </script>`);
  }
  if(req.url.startsWith('/upload/')) {
    const i=Number(req.url.split('/').pop()),chunks=[];
    req.on('data',c=>chunks.push(c));req.on('end',()=>{
      uploads.push(i);if(Buffer.concat(chunks).equals(images[i])) stale.delete(i);res.end('');
    });return;
  }
  if(req.url.startsWith('/poster/')) {
    const i=Number(req.url.split('/').pop());
    res.setHeader('content-type','image/jpeg');res.setHeader('cache-control','public,max-age=600');
    const behind=slow && i===3 && uploads.includes(i) && ++lateReads<=2;
    return res.end(images[stale.has(i)||behind?0:i]);
  }
  if(req.url==='/v') {
    loads++;
    return res.end(names.map((name,i)=>`<div class="library-card-root"><strong>${name}</strong>${i===3?'<div style="background-image:url(/poster/3);width:260px;height:150px"></div>':`<img width="260" height="150" src="/poster/${i}">`}</div>`).join(''));
  }
  res.end('');
});
async function run() {
  const start=Date.now();loads=0;logins=0;uploads.length=0;settings=0;notices.length=0;
  const session=createCoverSession({baseUrl:`http://127.0.0.1:${web.address().port}`,username:'dummy',password:'test'});
  const jobs=[];
  try {
    for(const [i,name] of names.entries()) jobs.push(await session.prepare({libraryName:name,expectedPaths:slow&&i===1?[dirs[1],dirs[0]]:[dirs[i]],image:images[i],imagePath:files[i],expectedPoster:`/upload_poster_${i}.jpg`,animated:false}));
    await session.verify(jobs,(job,note)=>{if(note) notices.push([job.libraryName,note]);});
  } finally {await session.close();}
  console.log('四库网页用时',Date.now()-start,'ms, 首页加载',loads,'次，上传库',uploads);
  assert.equal(logins,1);
  return jobs.map(job=>job.result);
}
(async()=>{
  if(process.env.TEST_CHROME) {
    const launch=chromium.launch.bind(chromium);
    chromium.launch=opts=>launch({...opts,executablePath:process.env.TEST_CHROME});
  }
  web.listen(0,'127.0.0.1');await once(web,'listening');
  try {
    const direct=await run();assert(direct.every(x=>x.applied),JSON.stringify(direct));assert.equal(loads,1);assert.deepEqual(uploads,[]);
    assert.equal(settings,0);
    stale.add(3);missOnce=true;
    const recovered=await run();assert(recovered.every(x=>x.applied),JSON.stringify(recovered));
    assert.equal(settings,3);assert.equal(commits,1);assert.equal(loads,2);assert.deepEqual(uploads,[]);
    assert(notices.every(([name])=>name===names[3]));assert(notices.some(([,note])=>note.includes('重新定位')));
    console.log('PASS 前三库跳过编辑，末行弹窗首次超时后自动重新定位、切换、保存一次、复核首页');
    missOnce=false;
    stale.add(1);stale.add(2);
    const repair=await run();assert(repair.every(x=>x.applied),JSON.stringify(repair));assert.equal(loads,3);assert.deepEqual(uploads,[1,2]);
    slow=true;
    stale.add(1);stale.add(2);stale.add(3);
    const delayed=await run();assert(delayed.every(x=>x.applied),JSON.stringify(delayed));
    assert.deepEqual(uploads,[1,2,3]);assert(lateReads>=3);
    console.log('PASS 目录展示顺序变化、首次点击未弹出文件选择器、首页连续两轮返回旧图，各库仅提交一次');
    slow=false;
    stale.add(2);
    moved=true;
    const changed=await run();assert(changed[2].failed);assert.match(changed[2].detail,/不一致/);assert.deepEqual(uploads,[]);
    console.log('PASS 整批首页核验、CSS 背景、同名缓存、两库补传、目录中途变化保护');
  } finally {web.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
