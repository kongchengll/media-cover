// 通过飞牛影视网页切换和核验自定义封面，直写未生效时补传静态图片。
const fs = require("fs");
const sharp = require("sharp");
const path = require("path");

function resolveChromium() {
  // 应用自带 chromium（如有）
  const bundled = path.join(__dirname, "..", ".chromium", "chrome");
  if (fs.existsSync(bundled)) return bundled;
  return null;
}

function getPlaywright() {
  try {
    return require("playwright");
  } catch (e) {
    throw new Error("Playwright 未安装: " + e.message);
  }
}

/** 登录影视并返回会话 */
async function loginAndOpenHome({ baseUrl, username, password, headless = true }) {
  const pw = getPlaywright();
  const exe = resolveChromium();
  const browser = await pw.chromium.launch({
    headless,
    ...(exe ? { executablePath: exe } : {}),
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  }).catch(err => {
    if (/executable (?:doesn't|does not) exist/i.test(err.message)) {
      const missing = new Error('缺少 Chromium，请在「媒体库」点击「登录并读取」下载浏览器');
      missing.code = 'BROWSER_MISSING';
      throw missing;
    }
    if (/missing dependencies|error while loading shared libraries/i.test(err.message)) {
      console.error('[Chromium]', err.message);
      throw new Error('浏览器缺少系统依赖，请检查 server.log 或手动填写媒体库目录');
    }
    throw err;
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(6000);
    await page.goto(baseUrl,{waitUntil:'domcontentloaded',timeout:15000});
    const passwordInput=page.locator('input[type="password"]:visible').first();
    await passwordInput.waitFor({timeout:8000});
    await page.locator('input[type="text"]:visible,input[autocomplete="username"]:visible').first().fill(username);
    await passwordInput.fill(password);
    await page.getByRole('button',{name:/登\s*录/}).first().click();
    try {await passwordInput.waitFor({state:'hidden',timeout:8000});}
    catch {throw new Error('影视登录失败，请检查账号密码');}
    // 禁用页面 HTTP 缓存，避免同名图片从浏览器缓存返回旧内容。
    await page.route('**/*',route=>route.continue());
    return { browser, page };
  } catch (err) {
    await browser.close().catch(()=>{});
    throw err;
  }
}

/** 进入设置-媒体库页面 */
async function gotoLibrarySettings(page, baseUrl, name) {
  await page.goto(`${baseUrl.replace(/\/+$/, "")}/v/settings/library`, {
    waitUntil: "domcontentloaded",
    timeout: 12000,
  });
  // 等到表格实际有数据再读行，普通账号可能没有设置页权限。
  await page.waitForFunction(target=>{
    const rows=document.querySelectorAll('table tr, [role="row"], [class*="table-row"]');
    return [...rows].some(row=>{
      const cells=row.querySelectorAll('td,[role="gridcell"],[class*="cell"]');
      return cells.length>=2 && (!target || cells[0].textContent.trim()===target) && cells[1].textContent.includes('/');
    });
  },name,{timeout:5000}).catch(()=>{});
}

/**
 * 列出影视中的所有媒体库（名称 + 路径，从设置页表格读取）
 */
async function listLibraries(opts) {
  const { baseUrl, username, password, headless = true } = opts;
  const session = await loginAndOpenHome({ baseUrl, username, password, headless });
  try {
    const page = session.page;
    await gotoLibrarySettings(page, baseUrl);

    const {readRows,discover} = require('./library-paths');
    const rows = await page.evaluate(readRows);
    if (rows.length) {
      let dbs=[];
      try {dbs=require('./writer').listMediaDbs();} catch { /* 远端影视不一定有本机数据库 */ }
      const libraries=discover(rows,dbs);
      if (libraries.length) return libraries;
    }

    // 兜底：普通账号无设置页权限 → 从首页媒体库墙读名称（无路径）
    await session.page.goto(`${opts.baseUrl.replace(/\/+$/, "")}/v`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    }).catch(() => null);
    await page.locator('[class*="library-card-root"] strong').first().waitFor({timeout:5000}).catch(()=>{});
    const names = await session.page.evaluate(() => {
      const out = [];
      for (const card of document.querySelectorAll('[class*="library-card-root"]')) {
        const s = card.querySelector("strong");
        if (s) {
          const t = (s.textContent || "").trim();
          if (t && !out.includes(t)) out.push(t);
        }
      }
      return out;
    });
    return names.map((n) => ({ name: n, path: "" }));
  } finally {
    await session.browser.close().catch(() => {});
  }
}

// 同一轮只登录一次，保存每个库的小图用于最终的首页比对，不在内存中积压原图。
function createCoverSession(credentials) {
  let login;
  const baseUrl=credentials.baseUrl;
  return {
    async prepare({image,expectedPoster,...opts}) {
      login ??= loginAndOpenHome(credentials).catch(err=>{throw new Error(safeReason(err,'影视登录'));});
      const {page}=await login;
      const job={...opts,baseUrl,uploaded:!expectedPoster,sample:await thumb(image),digest:digest(image)};
      if(!job.uploaded) return job;
      try {await submit(page,job,true);}
      catch(err) {
        if(!job.uploadSubmitted) throw new Error(safeReason(err,job.stage));
        job.failure=safeReason(err,job.stage);
      }
      return job;
    },
    async verify(jobs,progress) {
      const {page}=await login;
      await verifyBatch(page,baseUrl,jobs,progress);
    },
    async close() {
      if (login) await login.then(({browser})=>browser.close()).catch(()=>{});
    },
  };
}

function digest(data) {
  return require('node:crypto').createHash('sha256').update(data).digest('hex');
}

// 只重试打开编辑器。每次重新读取目标行，绝不因超时重复上传、保存或绕过目录校验。
async function openCoverEditor(page,job) {
  const {baseUrl,libraryName,expectedPaths}=job;
  const {readRows,verifyWebLibrary}=require('./library-paths');
  for(let attempt=0;attempt<2;attempt++) {
    try {
      job.stage='加载媒体库设置';
      await gotoLibrarySettings(page,baseUrl,libraryName);
      const row=await page.evaluate(readRows,{name:libraryName});
      verifyWebLibrary(row,expectedPaths);
      job.stage='打开媒体库菜单';
      const menu=await page.evaluateHandle(readRows,{name:libraryName,menu:true});
      let button;
      let direct;
      try {
        const current=await menu.evaluate(({name,text})=>({name,text}));
        // 表格异步刷新可能只改变顺序、换行或尾斜杠，仍须逐项核实全部目录。
        if(current.text!==row.text) verifyWebLibrary(current,expectedPaths);
        button=await menu.getProperty('button');
        direct=await button.evaluate(el=>{
          el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
          const caption=el.getAttribute('aria-label')||el.title||el.textContent;
          return !el.hasAttribute('aria-haspopup') && /^(编辑|更换|修改)(媒体库)?封面$/.test(caption.replace(/\s/g,''));
        });
        if(attempt) await button.hover({timeout:2000});
        await button.click({timeout:attempt?5000:3000});
      } finally {await button?.dispose();await menu.dispose();}
      if(!direct) {
        job.stage='查找编辑封面入口';
        const text=/^\s*(?:编辑|更换|修改)\s*(?:媒体库\s*)?封面\s*$/;
        const item=page.getByText(text).or(page.locator('[aria-label="编辑封面"],[aria-label="编辑媒体库封面"]').filter({hasNotText:text})).filter({visible:true});
        await item.click({timeout:attempt?5000:2500});
      }
      job.stage='打开编辑封面';
      const dialog=page.locator('[role="dialog"]:visible,[aria-modal="true"]:visible,.semi-modal-content:visible')
        .filter({hasText:/(编辑|更换|修改|媒体库)\s*(媒体库\s*)?封面/})
        .filter({hasNot:page.locator('[role="dialog"]:visible,[aria-modal="true"]:visible,.semi-modal-content:visible')});
      const label=dialog.getByText(/^自定义(?:封面)?$/).filter({visible:true});
      await label.waitFor({timeout:attempt?6500:3500});
      return {dialog,label};
    } catch(err) {
      if(attempt || !(err.name==='TimeoutError' || /not attached|detached|context was destroyed/i.test(err.message))) throw err;
      job.progress?.(job,`${job.stage}未完成，正在重新定位`);
      // 末行弹出的菜单可能被视口边缘裁切，重试时增加可用高度。
      const size=page.viewportSize();
      if(size && size.height<1200) await page.setViewportSize({...size,height:1200});
    }
  }
}

// 只认控件自身的状态。右侧已经显示新图时，左侧「默认」仍可能被选中。
async function customChecked({dialog,label}) {
  const radio=dialog.getByRole('radio',{name:'自定义',exact:true});
  if (await radio.count()===1) return radio.isChecked({timeout:3000});
  return label.evaluate(el=>{
    const group=el.closest('label,.semi-radio,[role="radio"]');
    const input=group?.control || group?.querySelector('input[type="radio"]');
    if (input) return input.checked;
    if (group?.hasAttribute('aria-checked')) return group.getAttribute('aria-checked')==='true';
    if (group?.matches('.semi-radio')) return group.classList.contains('semi-radio-checked');
    throw new Error('无法识别自定义选项');
  });
}

async function selectCustom(editor) {
  if (await customChecked(editor)) return false;
  await editor.label.click({timeout:5000});
  if (!await waitForCustom(editor)) throw new Error('未能选中自定义');
  return true;
}

async function waitForCustom(editor) {
  for (let i=0;i<20;i++) {
    if (await customChecked(editor)) return true;
    await editor.dialog.page().waitForTimeout(100);
  }
  return false;
}

// 以「自定义」的标签位置定位对应的预览卡，排除默认卡片和无关遮罩。
async function customCard({label}) {
  return label.evaluate(el=>{
    const dlg=el.closest('[role="dialog"],[aria-modal="true"],.semi-modal-content');
    const r=el.getBoundingClientRect(), x=r.left+r.width/2;
    const matches=selector=>[...dlg.querySelectorAll(selector)].filter(node=>{
      const box=node.getBoundingClientRect();
      return box.width>100 && box.height>80 && box.left<=x && box.right>=x && box.bottom<=r.top+5;
    });
    const cards=matches('[class*="library-card-root"]');
    const candidates=cards.length?cards:matches('[class*="inset-0"],img');
    if (!candidates.length) return null;
    const node=candidates.sort((a,b)=>b.getBoundingClientRect().bottom-a.getBoundingClientRect().bottom)[0];
    node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    const box=node.getBoundingClientRect();
    return {x:box.left+box.width/2,y:box.top+box.height/2};
  });
}

async function chooseFile(page,editor,job) {
  // 只在还没有选择文件时重试。弹窗动画或悬停遮罩可能吞掉第一次点击。
  for(let attempt=0;attempt<2;attempt++) {
    await editor.label.click({trial:true,timeout:3000});
    const pos=await customCard(editor);
    if (!pos) throw new Error('未定位到自定义卡片');
    await page.mouse.move(pos.x,pos.y);
    await page.waitForTimeout(attempt?300:100);
    const target=await customCard(editor);
    if(!target) throw new Error('未定位到自定义卡片');
    try {
      const [chooser]=await Promise.all([
        page.waitForEvent('filechooser',{timeout:attempt?4000:1800}),
        page.mouse.click(target.x,target.y),
      ]);
      return chooser;
    } catch(err) {
      if(attempt || err.name!=='TimeoutError') throw err;
      job.progress?.(job,'文件选择器未打开，正在重新定位自定义卡片');
    }
  }
}

async function uploadCover(page,editor,file,job) {
  job.stage='打开文件选择器';
  const chooser=await chooseFile(page,editor,job);
  job.stage='上传封面';
  await chooser.setFiles(file,{timeout:12000});
  const save=page.locator('[role="dialog"]:visible,[aria-modal="true"]:visible,.semi-modal-content:visible').getByRole('button',{name:/^保\s*存$/});
  job.stage='保存裁剪';
  const crop=await save.waitFor({timeout:5000}).then(()=>true,err=>{
    if(err.name!=='TimeoutError') throw err;
    return false;
  });
  if (crop) {
    await save.click({timeout:10000});
    await save.waitFor({state:'hidden',timeout:15000});
  }
  job.stage='复核自定义';
  await editor.dialog.waitFor({timeout:10000});
  await selectCustom(editor);
}

async function submit(page,job,upload) {
  // 补传也要重新检查唯一库名和全部目录，不能沿用上一页的菜单或坐标。
  const editor=await openCoverEditor(page,job);
  job.stage='选择自定义';
  const changed=await selectCustom(editor);
  if (!changed && !upload) return;
  if (upload) {
    job.stage='上传封面';
    const buffer=await fs.promises.readFile(job.imagePath);
    if(digest(buffer)!==job.digest) throw new Error('封面文件已变化，请重新生成');
    const name=path.basename(job.imagePath);
    const mimeType={'.jpg':'image/jpeg','.gif':'image/gif','.png':'image/png'}[path.extname(name)];
    await uploadCover(page,editor,{name,mimeType,buffer},job);
  }
  job.stage='提交封面';
  await editor.dialog.getByRole('button',{name:/^确\s*定$/}).click({timeout:5000});
  // 确定已点击，弹窗关闭或复核超时也不能再次上传，交给首页判定。
  if(upload) job.uploadSubmitted=true;
  await editor.dialog.waitFor({state:'hidden',timeout:8000});
  const saved=await openCoverEditor(page,job);
  job.stage='复核自定义';
  if (!await waitForCustom(saved)) throw new Error('影视未保存自定义选项');
}

const thumb=buf=>sharp(buf,{limitInputPixels:24000000}).resize(48,27,{fit:'fill'})
  .toColourspace('srgb').removeAlpha().raw().toBuffer();

// 在浏览器中一次读取整批媒体库。优先从卡片本身采样，兼容 blob、懒加载和 CSS 背景。
// 不依赖文件名，也不截取卡片下方的标题、倒影或悬停遮罩。
async function readHomeCards(names) {
  const visible=el=>el.getClientRects().length && getComputedStyle(el).visibility!=='hidden';
  const cards=[...document.querySelectorAll('[class*="library-card-root"], [class*="libraryCardRoot"], [data-library-card]')].filter(visible);
  if(!cards.length) {
    for(const title of document.querySelectorAll('strong')) {
      const card=title.closest('[class*="library-card"], [class*="libraryCard"], a[href]');
      if(card && visible(card) && !cards.includes(card)) cards.push(card);
    }
  }
  return Promise.all(names.map(async name=>{
    const hits=cards.filter(card=>{
      const title=card.querySelector('strong')||card.querySelector('[data-library-name],[class*="card-title"]');
      return (title?.textContent || card.getAttribute('aria-label') || card.innerText || '').trim()===name;
    });
    if(hits.length!==1) return {state:hits.length?'ambiguous':'missing'};
    const card=hits[0];
    const images=[...card.querySelectorAll('img')].filter(visible);
    const area=img=>img.clientWidth*img.clientHeight;
    let img=images.sort((a,b)=>area(b)-area(a))[0];
    if(!img) {
      const node=[card,...card.querySelectorAll('div,span')].find(el=>visible(el) && getComputedStyle(el).backgroundImage.includes('url('));
      const src=node && getComputedStyle(node).backgroundImage.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
      if(src) {
        img=new Image();img.src=src;
        await Promise.race([img.decode().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,300))]);
      }
    }
    if(!img || !img.complete || !img.naturalWidth) {
      card.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
      return {state:img?.complete && img.currentSrc?'broken':'loading'};
    }
    const src=img.currentSrc||img.src;
    try {
      const canvas=document.createElement('canvas');canvas.width=48;canvas.height=27;
      const ctx=canvas.getContext('2d');ctx.imageSmoothingQuality='high';
      ctx.drawImage(img,0,0,48,27);
      const rgba=ctx.getImageData(0,0,48,27).data;
      const rgb=[];
      for(let i=0;i<rgba.length;i+=4) rgb.push(rgba[i],rgba[i+1],rgba[i+2]);
      return {state:'loaded',src:src.startsWith('data:')?'':src,rgb};
    } catch {return {state:'loaded',src:src.startsWith('data:')?'':src};}
  }));
}

async function compareCard(job,card,responses) {
  if(card.state!=='loaded') return card.state;
  const response=responses.get(card.src);
  let pixels=card.rgb,bytes;
  if(!pixels || job.animated) {
    // 跨域图片禁止画布读像素。只检查浏览器为目标卡片实际收到的响应。
    if(!response) return 'unreadable';
    bytes=await response.body();
    if(digest(bytes)===job.digest) return 'ok';
    pixels=await thumb(bytes);
  }
  if(pixels.length!==job.sample.length) return 'unreadable';
  let error=0;
  for(let i=0;i<pixels.length;i++) error+=Math.abs(pixels[i]-job.sample[i]);
  if(error/pixels.length>10) return 'different';
  if(job.animated && !((await sharp(bytes).metadata()).pages>1)) return 'static';
  return 'ok';
}

async function inspectHome(page,baseUrl,jobs) {
  const responses=new Map();
  const remember=response=>{
    if(response.request().resourceType()==='image' && response.ok()) responses.set(response.url(),response);
  };
  page.on('response',remember);
  let waiting=jobs.slice();
  try {
    await page.goto(`${baseUrl.replace(/\/+$/, '')}/v`,{waitUntil:'domcontentloaded',timeout:10000});
    // 时间上限按整页计算，末尾有不可见的库也不会逐个等超时。
    const until=Date.now()+3500;
    do {
      const cards=await page.evaluate(readHomeCards,waiting.map(job=>job.libraryName));
      await Promise.all(waiting.map(async(job,i)=>{
        try {job.status=await compareCard(job,cards[i],responses);}
        catch {job.status='unreadable';}
      }));
      waiting=waiting.filter(j=>['loading','missing'].includes(j.status));
      if(!waiting.length) break;
      await page.waitForTimeout(140);
    } while(Date.now()<until);
  } catch {for(const job of waiting) job.status='offline';}
  finally {page.off('response',remember);}
}

const reasons={
  missing:'影视首页未找到该库，请核对账号可见范围',ambiguous:'影视首页有同名媒体库',
  loading:'影视首页封面未加载完成',broken:'影视首页封面加载失败',offline:'无法打开影视首页',
  unreadable:'未读到影视首页的封面内容',static:'影视首页仅返回静态图，动态效果未生效',
  different:'影视首页仍显示其他封面',
};

// 影视提交后可能仍在生成缩略图。整批共用退避时间，只读复查，不重新上传。
async function recheckSubmitted(page,baseUrl,jobs,progress) {
  let waiting=jobs.filter(job=>job.uploadSubmitted);
  for(const [round,delay] of [500,1200,2200].entries()) {
    // 离线和缺卡片时单次检查本身已有超时，最多额外检查一次。
    waiting=waiting.filter(job=>['different','broken','unreadable'].includes(job.status) ||
      (round===0 && ['loading','missing','offline'].includes(job.status)));
    if(!waiting.length) return;
    if(round===1) for(const job of waiting) progress(job,'封面已提交，正在复查影视首页');
    await page.waitForTimeout(delay);
    await inspectHome(page,baseUrl,waiting);
  }
}

async function verifyBatch(page,baseUrl,jobs,progress) {
  // 直写后先检查真实展示结果。已经生效时无需打开菜单，也不依赖飞牛的编辑弹窗。
  await inspectHome(page,baseUrl,jobs);
  await recheckSubmitted(page,baseUrl,jobs,progress);
  function finish(job,result) {
    job.result=result;
    progress(job);
  }
  function accepted(job) {
    if(job.status!=='ok') return false;
    finish(job,{applied:true,detail:job.uploaded?'网页上传后首页核验通过':'影视首页核验通过'});
    return true;
  }
  const retry=[];
  for(const job of jobs) {
    if(accepted(job)) continue;
    if(job.uploaded) continue;
    if(job.status==='static') {retry.push(job);continue;}
    if(job.status==='ambiguous') continue;
    job.progress=progress;
    job.wasStale=['different','broken'].includes(job.status);
    progress(job,'正在检查自定义封面');
    try {
      // 只切换选项，避免重传和裁剪。操作之后批量复查首页。
      await submit(page,job,false);
    } catch(err) {
      job.editorError=safeReason(err,job.stage);
    }
    retry.push(job);
  }
  if(retry.length) {
    await page.waitForTimeout(500);
    await inspectHome(page,baseUrl,retry);
  }
  const uploaded=[];
  for(const job of retry) {
    if(accepted(job)) continue;
    // 编辑器未能完成操作时保留具体原因，不能重复提交或对错库上传。
    if(job.editorError) continue;
    if(job.animated || job.uploaded || !job.wasStale || !['different','broken'].includes(job.status)) continue;
    progress(job,'首页未更新，正在通过影视网页补传');
    try {
      await submit(page,job,true);
    } catch(err) {
      job.failure=`网页补传失败，${safeReason(err,job.stage)}`;
    }
    if(job.uploadSubmitted) {
      job.uploaded=true;
      uploaded.push(job);
    }
  }
  if(uploaded.length) {
    await inspectHome(page,baseUrl,uploaded);
    await recheckSubmitted(page,baseUrl,uploaded,progress);
  }
  for(const job of jobs) {
    if(job.result) continue;
    if(job.status==='ok') job.result={applied:true,detail:'网页补传后首页核验通过'};
    else {
      const detail=job.failure || job.editorError || reasons[job.status] || '无法核验影视首页';
      const failed=!!job.failure || job.status==='different' || job.status==='broken';
      job.result={applied:false,failed,detail};
    }
  }
}

function safeReason(err,stage) {
  const reason=String(err.message||'').split('\n')[0].replace(/^page\.evaluate(?:Handle)?: Error: /,'');
  if(/^(影视|媒体库|无法|未能|缺少|自定义|浏览器|未定位|首页|封面文件|打开编辑封面|加载媒体库设置|打开媒体库菜单|查找编辑封面入口|选择自定义|提交封面|复核自定义|打开文件选择器|保存裁剪|上传封面)/.test(reason)) return reason;
  return `${stage}${/timeout/i.test(reason)?'超时':'失败'}`;
}

module.exports = { createCoverSession, listLibraries, resolveChromium, safeReason };
