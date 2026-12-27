(() => {
  'use strict';
  const $ = id=>document.getElementById(id);
  const $$ = sel=>[...document.querySelectorAll(sel)];
  const base=(location.pathname.match(/^\/app\/[^/]+/)?.[0]||'')+'/api/';
  const pageVersion=new URL(document.currentScript.src).searchParams.get('v');
  function checkVersion(version) {
    const warning=$('versionWarning');
    warning.hidden=version===pageVersion;
    warning.textContent=warning.hidden?'':`页面 v${pageVersion} 与运行中的服务${version?' v'+version:''} 版本不一致，请在应用中心停止并重新启动套件，然后刷新页面。`;
  }
  const styles={
    petals:'柔彩扇形',diagonal:'斜切主视觉',columns:'直列海报墙',grid:'倾斜海报墙',cards:'圆角叠卡',showcase:'横幅海报列',
    triptych:'三幕剧照',backdrop:'沉浸影院',center:'柔雾居中',filmstrip:'胶片票根',mosaic:'满屏拼贴',duotone:'双色光影',
  };
  const defaults={style:'petals',background:'blur',blur:26,font:'sans',showEnglish:true,color:''};
  let cfg, scope='', demo={}, dirty=false, busy=false, passwordSaved=false, passwordChanged=false, saving=false;
  let revision=0, toastTimer, previewTimer, rendering=false, pending=false, currentUrl, currentFormat;
  // 同名行合为一个库。未带库名的普通路径保持旧版的一行一库行为。
  let lastDirectoryText,parsedGroups;
  function readGroups(strict=false) {
    const text=$('mediaDirs').value;
    if(!strict && lastDirectoryText===text) return parsedGroups;
    const groups=new Map(),owners=new Map();
    for (const raw of text.split(/\r?\n/)) {
      const line=raw.trim();if(!line) continue;
      const named=/^(.+?)\s+\|\s+(.+)$/.exec(line);
      const name=named?.[1].trim() || '', dir=(named?.[2]||line).trim();
      if(strict && !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(dir)) throw new Error(`请核对「${name||dir}」的 NAS 绝对路径`);
      const key=name?'library:'+name:'path:'+dir;
      if(owners.has(dir)) {
        if(strict && owners.get(dir)!==key) throw new Error('同一目录不能重复分配给不同媒体库');
        continue;
      }
      owners.set(dir,key);
      if(!groups.has(key)) groups.set(key,{name,paths:[]});
      groups.get(key).paths.push(dir);
    }
    lastDirectoryText=text;parsedGroups=[...groups.values()];
    return parsedGroups;
  }
  function showGroups(groups) {
    $('mediaDirs').value=groups.flatMap(({name,paths})=>paths.map(p=>name?`${name} | ${p}`:p)).join('\n');
  }
  function directoryConfig() {
    const groups=readGroups(true);
    return {
      mediaDirs:groups.map(g=>g.paths[0]),
      mediaNames:Object.fromEntries(groups.filter(g=>g.name).map(g=>[g.paths[0],g.name])),
      mediaSources:Object.fromEntries(groups.filter(g=>g.paths.length>1).map(g=>[g.paths[0],g.paths])),
    };
  }
  const dirs=()=>readGroups().map(g=>g.paths[0]);
  const groupFor=root=>readGroups().find(g=>g.paths[0]===root);
  const label=root=>groupFor(root)?.name||root.split(/[\\/]/).filter(Boolean).pop();
  function notify(s) {
    $('toast').textContent=s; $('toast').classList.add('show');clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>$('toast').classList.remove('show'),3200);
  }
  async function api(endpoint,data,signal) {
    const r=await fetch(base+endpoint,data===undefined?{}:{signal,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    if(endpoint==='preview' && r.ok) return r;
    const json=await r.json();
    if(!json.ok) throw new Error(json.error||'请求失败');
    return json.data;
  }
  function changed() {
    dirty=true;revision++;$('save').classList.add('dirty');$('save').disabled=saving;
  }
  function theme(dark) {
    document.documentElement.classList.toggle('dark',dark);$('theme').setAttribute('aria-pressed',String(dark));
    try { localStorage.setItem('media-cover-theme',dark?'dark':'light'); } catch {}
  }
  let dark=matchMedia('(prefers-color-scheme: dark)').matches;
  try { const t=localStorage.getItem('media-cover-theme');if(t) dark=t==='dark'; } catch {}
  theme(dark);
  $('theme').onclick=()=>theme(!document.documentElement.classList.contains('dark'));
  function page(id) {
    $$('[data-tab]').forEach(b=>{b.setAttribute('aria-pressed',String(b.dataset.tab===id));$(b.dataset.tab).hidden=b.dataset.tab!==id;});
    if(id==='studio' && cfg) {syncScope();paint();preview();}
    if(id==='jobs') refresh();
    window.scrollTo(0,0);
  }
  $$('[data-tab]').forEach(b=>b.onclick=()=>page(b.dataset.tab));
  function syncScope() {
    const roots=dirs();
    if(!roots.includes(scope)) scope='';
    $('scope').replaceChildren(new Option('默认样式',''));
    const names=roots.map(label);
    roots.forEach((root,i)=>{
      const n=names[i];const display=names.indexOf(n)===names.lastIndexOf(n)?n:root;
      $('scope').add(new Option(display,root));
    });
    $('scope').value=scope;updateButtons();
  }
  function values() {
    const legacy=cfg.titleConfig?.[label(scope)]||cfg.titleConfig?.[scope.split(/[\\/]/).pop()]||[];
    return { ...defaults,...Object.fromEntries(Object.keys(defaults).map(k=>[k,cfg[k]??defaults[k]])),
      ...(scope?{zhName:legacy[0]||'',enName:legacy[1]||'',...cfg.libraryOptions[scope]}:demo) };
  }
  function set(key,value,delay=60) {
    if(!cfg) return;
    if(scope) {
      cfg.libraryOptions[scope]??={};cfg.libraryOptions[scope][key]=value;
    } else if(['zhName','enName'].includes(key)) {
      demo[key]=value;
    } else cfg[key]=value;
    changed();
    paint();preview(delay);
  }
  function pressed(nodes,test) {for(const el of nodes) el.setAttribute('aria-pressed',String(test(el)));}
  function paint() {
    const v=values();
    pressed($$('#styles button'),b=>b.dataset.id===v.style);
    const rail=$('styles'), selected=rail.querySelector('[aria-pressed=true]');
    if(selected && rail.scrollWidth>rail.clientWidth) {
      const x=selected.getBoundingClientRect().left-rail.getBoundingClientRect().left;
      if(x<0 || x+selected.offsetWidth>rail.clientWidth) rail.scrollLeft+=x-(rail.clientWidth-selected.offsetWidth)/2;
    }
    for (const id of ['font','background','format']) {
      pressed($$('#'+id+' button'),b=>b.dataset.value===(id==='format'?cfg.outputFormat:v[id]));
    }
    $('zhName').placeholder=scope?label(scope):'电影';
    for(const id of ['zhName','enName']) if(document.activeElement!==$(id)) $(id).value=v[id]||'';
    $('showEnglish').checked=v.showEnglish;$('enName').disabled=!v.showEnglish;
    $('blur').style.setProperty('--progress', ((v.blur-8)/56*100)+'%');
    $('blur').value=v.blur;$('blurValue').value=v.blur;
    const fixed=['backdrop','duotone','diagonal','showcase','triptych','mosaic'].includes(v.style);
    $('backgroundLine').hidden=fixed;$('blurLine').hidden=fixed||v.background==='solid';
    pressed($$('[data-color]'),b=>b.dataset.color===v.color);
    const custom=v.color && !$$('[data-color]').some(b=>b.dataset.color===v.color);
    $('custom').classList.toggle('on',!!custom);
    $('custom').style.background=custom?v.color:'';
    if(custom) $('color').value=v.color;
    $('source').textContent=scope?label(scope):'示例 · '+(v.zhName||'电影');
    $('reset').textContent=scope?'跟随默认':'重置样式';
    updateButtons();
  }
  for(const [id,name] of Object.entries(styles)) {
    const btn=document.createElement('button');const img=new Image();const text=document.createElement('span');
    img.src='images/styles/'+id+'.png';img.alt='';text.textContent=name;btn.dataset.id=id;
    btn.append(img,text);$('styles').append(btn);btn.onclick=()=>set('style',id);
  }
  $('scope').onchange=e=>{scope=e.target.value;paint();preview();};
  for(const id of ['font','background','format']) {
    for(const b of $$('#'+id+' button')) b.onclick=()=>{
      if(!cfg) return;
      if(id==='format') {
        cfg.outputFormat=b.dataset.value;
        changed();paint();preview();
      }
      else set(id,b.dataset.value);
    };
  }
  for(const btn of $$('[data-color]')) {
    btn.style.backgroundColor=btn.dataset.color;btn.setAttribute('aria-label',btn.title);
    btn.onclick=()=>set('color',btn.dataset.color);
  }
  for (const group of $$('nav,#styles,#colors,.inspector .seg')) {
    group.addEventListener('keydown',e=>{
      if (!['ArrowLeft','ArrowRight'].includes(e.key) || e.target.tagName!=='BUTTON') return;
      const buttons=[...group.querySelectorAll('button')];
      const next=buttons[(buttons.indexOf(e.target)+(e.key==='ArrowLeft'?-1:1)+buttons.length)%buttons.length];
      e.preventDefault();next.focus({preventScroll:true});next.click();
    });
  }
  for(const id of ['zhName','enName','color','blur']) $(id).oninput=e=>set(id,id==='blur'?+e.target.value:e.target.value,320);
  $('showEnglish').onchange=e=>set('showEnglish',e.target.checked);
  $('reset').onclick=()=>{
    if(scope) delete cfg.libraryOptions[scope];else {Object.assign(cfg,defaults);demo={};}
    changed();paint();preview();
  };
  // 只允许一个渲染在途；快速拖动时只拿最终值，旧响应不覆盖新选择。
  let generation=0,forceRefresh=false,previewRequest;
  function preview(delay=40,force=false) {
    previewRequest?.abort();
    generation++;forceRefresh ||= force;pending=false;
    clearTimeout(previewTimer);$('previewError').hidden=true;$('stage').classList.add('busy');
    $('download').disabled=true;$('stage').disabled=true;$('appliedStyle').textContent='';
    previewTimer=setTimeout(()=>{pending=true;render();},delay);
  }
  async function render() {
    if(rendering||!pending) return;
    const ticket=generation, options=values(), format=cfg.outputFormat;
    const refresh=forceRefresh;forceRefresh=false;rendering=true;pending=false;
    if(scope && !options.zhName) options.zhName=label(scope);
    try {
      const group=groupFor(scope);
      previewRequest=new AbortController();
      const res=await api('preview',{root:scope,sources:group?.paths,libraryName:group?.name,options,format,refresh},previewRequest.signal);
      const blob=await res.blob();if(ticket!==generation) return;
      const url=URL.createObjectURL(blob);const img=new Image();img.src=url;
      await img.decode();
      if(ticket!==generation){URL.revokeObjectURL(url);return;}
      if(currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl=url;currentFormat=format;$('image').src=url;
      $('dimensions').textContent=`${img.naturalWidth} × ${img.naturalHeight}`;
      const actual=res.headers.get('X-Cover-Style');
      $('appliedStyle').textContent=styles[actual] && actual!==options.style?`自适应 · ${styles[actual]}`:'';
      $('download').disabled=false;$('stage').disabled=false;
    } catch(e) {
      if(ticket===generation) {$('previewError').hidden=false;$('previewError').querySelector('span').textContent=e.message;}
    } finally {
      rendering=false;if(ticket===generation) $('stage').classList.remove('busy');if(pending) render();
    }
  }
  $('stage').onclick=()=>{if(currentUrl){$('large').querySelector('img').src=currentUrl;$('large').showModal();}};
  $('large').onclick=()=>$('large').close();$('retry').onclick=()=>preview(0,true);
  $('download').onclick=()=>{
    const a=document.createElement('a');a.href=currentUrl;a.download=(values().zhName||$('zhName').placeholder)+'.'+currentFormat;a.click();
  };
  function schedule() {
    $('watchIntervalMin').hidden=!$('watchEnabled').checked;
    $('schedule').hidden=!$('enabled').checked;
    $('time').hidden=$('period').value!=='daily';$('cron').hidden=!$('time').hidden;
  }
  function passPlaceholder() {
    $('mediaPass').placeholder=passwordSaved && $('mediaWebUrl').value.trim()===cfg.mediaWebUrl?'已保存':'输入密码';
  }
  $('library').oninput=e=>{
    if(!cfg) return;
    if(e.target.id==='mediaPass') passwordChanged=true;
    if(e.target.id==='mediaWebUrl') passPlaceholder();
    if(e.target.id==='mediaDirs') $('found').replaceChildren();
    changed();schedule();updateButtons();
  };
  $('period').onchange=schedule;
  function account() {
    return {mediaWebUrl:$('mediaWebUrl').value.trim()||'http://localhost:8005',mediaUser:$('mediaUser').value.trim(),
      ...(passwordChanged?{mediaPass:$('mediaPass').value}:{})};
  }
  async function working(btn,title,fn) {
    const prev=btn.textContent;btn.disabled=true;btn.textContent=title;
    try {await fn();} catch(e) {notify(e.message);} finally {btn.disabled=false;btn.textContent=prev;}
  }
  function applyRepairs(repaired) {
    if (!repaired?.length) return;
    const groups=readGroups().map(group=>{
      const old=group.paths[0], fix=repaired.find(item=>item.old===old);
      if(!fix) return group;
      if(scope===old) scope=fix.paths[0];
      if(cfg.libraryOptions[old]) {
        cfg.libraryOptions[fix.paths[0]]=cfg.libraryOptions[old];
        delete cfg.libraryOptions[old];
      }
      return fix;
    });
    showGroups(groups);syncScope();
  }
  async function scan() {
    if(!dirs().length) throw new Error('请先添加目录');
    const stamp=revision;
    const {libraries,repaired}=await api('scan',directoryConfig());
    if(stamp!==revision) return;
    if(repaired?.length) {applyRepairs(repaired);changed();}
    const roots=dirs();$('found').replaceChildren();
    for(const root of roots) {
      const lib=libraries.find(l=>l.path===root);const b=document.createElement('button');
      b.textContent=label(root);const span=document.createElement('span');
      const paths=groupFor(root)?.paths||[root];b.title=paths.join('\n');
      const missing=lib?.unavailable?.length||0;
      const count=paths.length>1?`${paths.length} 个目录 · `:'';
      span.textContent=lib?.needsRepair?'请重新登录并读取':lib?.itemCount?`${count}${lib.itemCount} 项 · ${missing?missing+' 个不可访问':lib.posterCount+' 张海报'}`:missing?'目录不可访问':'未找到影片';
      b.append(span);b.disabled=!lib?.itemCount;b.onclick=()=>{scope=root;page('studio');};$('found').append(b);
    }
  }
  $('scan').onclick=()=>working($('scan'),'扫描中',scan);
  $('discover').onclick=()=>working($('discover'),'读取中',async()=>{
    const auth=account();
    const login=()=>api('testauth',{...auth,apiBase:auth.mediaWebUrl});
    let r=await login();
    if(r.needBrowser) {
      const prompt=$('browserPrompt');prompt.returnValue='';prompt.showModal();
      await new Promise(resolve=>prompt.addEventListener('close',resolve,{once:true}));
      if(prompt.returnValue!=='download') return;
      $('discover').textContent='下载中…';
      let task=await api('browser',{confirm:true});
      while(task.state==='downloading') {
        await new Promise(resolve=>setTimeout(resolve,2000));
        task=await api('browser');
      }
      if(task.state==='timeout') throw new Error('浏览器下载超时，可重试或手动填写目录');
      if(task.state!=='ready') throw new Error('下载失败，请查看 browser-install.log 或手动填写目录');
      if(JSON.stringify(auth)!==JSON.stringify(account())) throw new Error('连接设置已更改，请重新登录');
      $('discover').textContent='读取中';r=await login();
      if(r.needBrowser) throw new Error('未找到浏览器，请检查 browser-install.log');
    }
    if(!r.groups?.length) throw new Error('未读取到媒体库路径');
    const previous=readGroups(),incoming=r.groups.map(g=>({name:g.name,paths:[...g.paths,...g.unresolved]}));
    const fresh=new Set(incoming.flatMap(g=>g.paths));
    const keep=[];
    for (const group of previous) {
      const old=group.paths[0];
      const replacement=incoming.find(g=>g.name===group.name);
      if(replacement) {
        const root=replacement.paths[0];
        if(cfg.libraryOptions[old] && !cfg.libraryOptions[root]) cfg.libraryOptions[root]=cfg.libraryOptions[old];
        continue;
      }
      if(!group.name && old.includes('/团队文件/') && incoming.some(g=>g.paths.some(p=>p.endsWith(old.split('/团队文件/')[0])))) continue;
      const paths=group.paths.filter(p=>!fresh.has(p));
      if(paths.length) keep.push({...group,paths});
    }
    showGroups([...keep,...incoming]);changed();syncScope();$('found').replaceChildren();
    const unresolved=r.groups.flatMap(g=>g.unresolved);
    if(unresolved.length) {
      const area=$('mediaDirs'), start=area.value.indexOf(unresolved[0]);
      area.focus();area.setSelectionRange(start,start+unresolved[0].length);
      throw new Error(`${unresolved.length} 个目录未定位，请改为 NAS 真实绝对路径`);
    }
    await scan();
  });
  async function save(silent=false) {
    if(!cfg||saving) return false;
    const stamp=revision;
    saving=true;$('save').disabled=true;updateButtons();
    try {
      const [h,m]=$('time').value.split(':');
      const patch={...account(),...directoryConfig(),previewTitles:demo,libraryOptions:cfg.libraryOptions,
        ...Object.fromEntries(Object.keys(defaults).map(k=>[k,cfg[k]])),outputFormat:cfg.outputFormat,outputDir:$('outputDir').value.trim(),
        watchEnabled:$('watchEnabled').checked,watchIntervalMin:Number($('watchIntervalMin').value),
        enabled:$('enabled').checked,cron:$('period').value==='daily'?`${+m} ${+h} * * *`:$('cron').value.trim(),autoWrite:$('autoWrite').checked};
      if(!patch.cron) throw new Error('请填写定时时间');
      const saved=await api('config',patch);
      if(passwordChanged) passwordSaved=!!patch.mediaPass;
      else if(cfg.mediaWebUrl!==patch.mediaWebUrl) passwordSaved=false;
      cfg.mediaWebUrl=patch.mediaWebUrl;
      if(stamp!==revision) {notify('还有未保存的更改');return false;}
      applyRepairs(saved.repaired);
      passwordChanged=false;$('mediaPass').value='';passPlaceholder();dirty=false;
      $('save').classList.remove('dirty');syncScope();
      if(silent && saved.repaired?.length) {notify('已拆分目录，请核对后重新选择媒体库');return false;}
      if(!silent) notify('已保存');return true;
    } catch(e) {notify(e.message);return false;}
    finally {saving=false;$('save').disabled=!dirty;updateButtons();}
  }
  $('save').onclick=()=>save();
  $('applySettings').onclick=async()=>{if(await save()){scope=dirs()[0]||'';page('studio');}};
  let previousSelection=null, pendingSelection=new Set(), failed=[], failedDesign, statusTimer, statusVersion=0;
  function updateButtons() {
    const write=$('autoWrite').checked, verb=write?'应用':'生成', n=dirs().length;
    $('run').textContent=busy?'生成中…':!n?'添加媒体库':n>1?`批量${verb}`:verb+'封面';
    $('runAll').textContent=busy?'生成中…':'全部'+verb;
    for(const id of ['run','runAll','pickJobs','retryFailed','applySettings']) $(id).disabled=busy||saving||!cfg;
  }
  function effectiveStyle(root) {
    return cfg.libraryOptions[root]?.style || cfg.style;
  }
  function selectionCount() {
    const n=pendingSelection.size, total=dirs().length;
    $('pickCount').textContent=`已选 ${n} / ${total}`;
    $('pickAll').textContent=n===total?'取消全选':'全选';
    $('generate').disabled=!n;
    const action=$('autoWrite').checked?'应用':'生成';
    $('generate').textContent=n===total?`全部${action}`:`${action} ${n} 个库`;
  }
  function styleThumb(style) {
    const img=new Image();img.alt='';img.src=`images/styles/${Object.hasOwn(styles,style)?style:'cards'}.png`;
    return img;
  }
  function drawChoices() {
    const list=$('choices'), roots=dirs(), names=roots.map(label);
    const query=$('filter').value.trim().toLowerCase();
    const uniform=$('styleMode').value==='shared'?values().style:null;
    list.replaceChildren();
    for(const root of roots) {
      const name=label(root);
      if(query && !`${name} ${groupFor(root).paths.join(' ')}`.toLowerCase().includes(query)) continue;
      const row=document.createElement('label'), check=document.createElement('input');
      const text=document.createElement('span'), tag=document.createElement('small');
      const style=uniform||effectiveStyle(root);
      check.type='checkbox';check.checked=pendingSelection.has(root);check.value=root;
      check.onchange=()=>{
        if(check.checked) pendingSelection.add(root);else pendingSelection.delete(root);
        selectionCount();
      };
      text.textContent=name;row.title=groupFor(root).paths.join('\n');
      if(names.indexOf(name)!==names.lastIndexOf(name)) {
        const path=document.createElement('small');path.textContent=root;text.append(path);
      }
      tag.textContent=styles[style]||styles.cards;
      row.append(styleThumb(style),text,tag,check);list.append(row);
    }
    if(!list.children.length) list.textContent='没有匹配的媒体库';
    selectionCount();
  }
  function pick() {
    const roots=dirs();
    if(roots.length<2) return run(roots);
    // 预览切换不修改已经确认的批量范围；目录被删除时从选择中剔除。
    const prior=previousSelection?.filter(d=>roots.includes(d));
    pendingSelection=new Set(prior?.length?prior:scope?[scope]:roots);
    $('styleMode').value='shared';
    $('styleMode').selectedOptions[0].textContent=`统一 · ${styles[values().style]}`;
    $('filter').hidden=roots.length<7;$('filter').value='';
    drawChoices();$('batch').showModal();$('choices').scrollTop=0;
  }
  $('filter').oninput=drawChoices;$('styleMode').onchange=drawChoices;
  $('pickAll').onclick=()=>{
    const roots=dirs();pendingSelection=new Set(pendingSelection.size===roots.length?[]:roots);
    $('filter').value='';drawChoices();
  };
  $('back').onclick=()=>$('batch').close();
  function sharedDesign() {
    const draft=values();
    return Object.fromEntries(Object.keys(defaults).map(k=>[k,draft[k]]));
  }
  $('generate').onclick=()=>{
    const selection=dirs().filter(d=>pendingSelection.has(d));if(!selection.length) return;
    const design=$('styleMode').value==='shared'?sharedDesign():undefined;
    $('batch').close();run(selection,design,true);
  };
  async function run(roots,design,remember=false) {
    if(!dirs().length){page('library');$('mediaDirs').focus();return;}
    if(!roots.length || busy || saving) return;
    const autoWrite=$('autoWrite').checked;
    if(autoWrite && !$('versionWarning').hidden) return notify('请重启套件使新版生效后再应用封面');
    if(autoWrite) {
      const list=roots.map(label);
      const auth=account();
      const canLogin=auth.mediaUser && (auth.mediaPass ?? (passwordSaved && auth.mediaWebUrl===cfg.mediaWebUrl));
      const action=canLogin?'设置自定义封面':'写入封面，保存影视账号后可自动应用';
      $('confirm').querySelector('p').textContent=`将为 ${roots.length} 个媒体库${action}。${list.slice(0,5).join('、')}${list.length>5?'…':''}`;
      $('confirm').returnValue='';$('confirm').showModal();
      const confirmed=await new Promise(resolve=>$('confirm').onclose=()=>resolve($('confirm').returnValue==='yes'));
      if(!confirmed) return;
    }
    if(dirty && !await save(true)) return;
    busy=true;updateButtons();
    try {
      // 即使全选也发送明确的目录集合，避免其他客户端刚新增的库被意外覆盖。
      await api('run',{roots,design,autoWrite});
      if(remember) previousSelection=[...roots];
      page('jobs');
    } catch(e) {notify(e.message);busy=false;updateButtons();}
  }
  $('accept').onclick=()=>$('confirm').close('yes');$('cancel').onclick=()=>$('confirm').close();
  $('run').onclick=pick;$('pickJobs').onclick=pick;$('runAll').onclick=()=>run(dirs(),dirs().length>1?sharedDesign():undefined);
  $('retryFailed').onclick=()=>run(failed,failedDesign);
  const statusLabels={waiting:'等待中',rendering:'生成中',generated:'已生成',applying:'应用中',verifying:'核验中',applied:'已应用',pending:'待确认',failed:'失败'};
  function drawResults(result,running) {
    const entries=result?.entries||[],list=$('results');
    const done=entries.filter(item=>['generated','applied','pending','failed'].includes(item.status)).length;
    const phase=entries.some(e=>e.status==='rendering')?'生成中':entries.some(e=>e.status==='applying')?'应用中':entries.some(e=>e.status==='verifying')?'核验中':'生成中';
    const count=phase==='核验中'?done:entries.filter(e=>!['waiting','rendering','applying'].includes(e.status)).length;
    $('status').textContent=running?`${phase} · ${count} / ${entries.length}`:result?'上次任务':'空闲';
    $('status').classList.toggle('busy',running);
    $('libraries').textContent=entries.length||result?.libraries||'—';
    $('banners').textContent=result?.banners??'—';$('updates').textContent=result?.updates??'—';
    $('errors').textContent=result?.errors.length??'—';
    failed=entries.filter(item=>['failed','pending'].includes(item.status) && dirs().includes(item.root)).map(item=>item.root);
    $('retryFailed').textContent=result?.pending?'重试未完成项':'重试失败项';
    failedDesign=result?.design?.style?result.design:undefined;
    $('retryFailed').hidden=running||!failed.length;
    list.hidden=!entries.length;
    const key=JSON.stringify(entries);if(list.dataset.state===key) return;
    list.dataset.state=key;list.replaceChildren();
    for(const item of entries) {
      const row=document.createElement('div'),name=document.createElement('span');
      const style=document.createElement('small'),status=document.createElement('b');
      row.title=item.root;row.dataset.status=item.status;name.textContent=item.name;
      if(item.error || item.note || entries.some(other=>other!==item && other.name===item.name)) {
        const info=document.createElement('small');info.textContent=item.error||item.note||item.root;name.append(info);
      }
      style.textContent=styles[item.style]||'';status.textContent=statusLabels[item.status];
      const thumb=styleThumb(item.style);
      if(item.thumb) {
        thumb.src=base+'thumb/'+item.thumb;
        thumb.alt=item.name+' · 本次生成';
      }
      row.append(thumb,name,style,status);list.append(row);
    }
  }
  const triggers={manual:'手动',watch:'入库',scheduled:'定时','first-run':'启动'};
  let historyVersion=0;
  async function showHistory() {
    if (!$('history').open) return;
    const ticket=++historyVersion;
    try {
      const {items}=await api('history?limit=50');
      if(ticket!==historyVersion) return;
      const list=$('historyItems');list.replaceChildren();
      $('clearHistory').hidden=!items.length;
      if(!items.length) list.textContent='暂无记录';
      for(const entry of items) {
        const row=document.createElement('div');
        const time=new Date(entry.at).toLocaleString('zh-CN',{hour12:false});
        for(const text of [`${time} · ${triggers[entry.trigger]||'手动'}`,`生成 ${entry.banners} · 已应用 ${entry.updates}${entry.pending?` · 待确认 ${entry.pending}`:''} · 失败 ${entry.errorCount} · ${(entry.durationMs/1000).toFixed(1)} 秒`]) {
          const span=document.createElement('span');span.textContent=text;row.append(span);
        }
        if(entry.errorCount) row.title=(entry.errorSample||[]).join('\n');
        list.append(row);
      }
    } catch(e) {notify(e.message);}
  }
  $('history').ontoggle=showHistory;
  $('clearHistory').onclick=async()=>{
    if(!window.confirm('清空全部历史记录？')) return;
    try {await api('history/clear',{});await showHistory();} catch(e) {notify(e.message);}
  };
  let historyLastRun;
  async function refresh() {
    clearTimeout(statusTimer);
    const ticket=++statusVersion;
    try {
      const st=await api('status');if(ticket!==statusVersion) return;
      checkVersion(st.version);
      if(st.lastRun!==historyLastRun) {historyLastRun=st.lastRun;showHistory();}
      busy=st.running;updateButtons();drawResults(st.currentResult||st.lastResult,busy);
      $('lastRun').textContent=!busy && st.lastRun?new Date(st.lastRun).toLocaleString('zh-CN'):'';
      const log=st.log.join('\n');if(log!==$('log').textContent){$('log').textContent=log;$('log').scrollTop=$('log').scrollHeight;}
    } catch { $('status').textContent='连接中断'; }
    finally {if(ticket===statusVersion) statusTimer=setTimeout(refresh,busy?850:5000);}
  }
  async function init() {
    const data=await api('config');checkVersion(data.version);cfg={...defaults,...data.cfg};passwordSaved=data.hasPassword;demo=cfg.previewTitles||{};
    if(!Object.hasOwn(styles,cfg.style)) cfg.style=['minimal','wide','gradient','fullscreen','glass'].includes(cfg.style)?'backdrop':'cards';
    for(const key of ['mediaWebUrl','mediaUser','outputDir','cron']) $(key).value=cfg[key]||'';
    const interval=String(cfg.watchIntervalMin || 3);
    if (![...$('watchIntervalMin').options].some(o=>o.value===interval)) $('watchIntervalMin').add(new Option(`每 ${interval} 分钟`,interval));
    $('watchIntervalMin').value=interval;
    for(const key of ['autoWrite','enabled','watchEnabled']) $(key).checked=!!cfg[key];
    showGroups(cfg.mediaDirs.map(root=>({name:cfg.mediaNames[root],paths:cfg.mediaSources?.[root]||[root]})));
    passPlaceholder();
    const daily=/^(\d+) (\d+) \* \* \*$/.exec(cfg.cron);
    $('period').value=daily?'daily':'cron';if(daily)$('time').value=`${daily[2].padStart(2,'0')}:${daily[1].padStart(2,'0')}`;
    schedule();scope=dirs()[0]||'';syncScope();paint();preview(0);refresh();
    if(data.repaired?.length) {
      changed();
      notify(`已修复 ${data.repaired.length} 个库的拼接目录，请核对后保存`);
    }
  }
  init().catch(e=>{notify(e.message);$('studio').inert=true;$('previewError').hidden=false;$('previewError').querySelector('span').textContent=e.message;$('retry').hidden=true;});
})();
