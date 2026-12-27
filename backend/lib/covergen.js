// 16:9 封面。预览、静态导出和动画共享同一份素材选择与排版。
const path = require('path');
const fonts = require('./fonts');
const sans = fonts.init();
const sharp = require('sharp');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');
const W = 1920, H = 1080;
const FORMATS = ['png', 'jpg', 'gif'];
// 海报位数量同时限制每个库的解码量，横向剧照单独取材。
const SLOTS = {
  petals:5, diagonal:1, columns:9, grid:12, cards:3, showcase:5,
  triptych:3, backdrop:1, center:1, filmstrip:3, mosaic:24, duotone:1,
};
const STYLES = Object.keys(SLOTS);
const BACKGROUNDS = ['blur', 'solid'];
const resolveFontDir = fonts.fontDir;
const serifFile = path.join(resolveFontDir(), 'NotoSerifSC-Regular.otf');
const serifFamily = fonts.readFamilyName(serifFile) || 'Noto Serif SC';
function normalizeFormat(f) {
  const ext = String(f).toLowerCase();
  if (ext==='jpeg') return 'jpg';
  return FORMATS.includes(ext) || ext==='webp' ? ext : 'png';
}
const normalizeBackground = b => b === 'solid' ? 'solid' : 'blur';
function normalizeStyle(s) {
  if (s==='film') return 'filmstrip';
  if (s==='split') return 'diagonal';
  if (STYLES.includes(s)) return s;
  return ['wide','minimal','gradient','fullscreen','glass'].includes(s) ? 'backdrop' : 'cards';
}
const EN = {电影:'MOVIES', 电视剧:'TV SERIES', 剧集:'TV SERIES', 动漫:'ANIME', 动画:'ANIMATION',
  纪录片:'DOCUMENTARIES', 综艺:'VARIETY SHOWS', 国产电影:'CHINESE CINEMA', 欧美电影:'WESTERN CINEMA',
  儿童:'KIDS', 演唱会:'CONCERTS', '4K电影':'4K ULTRA HD', 音乐:'MUSIC', 国漫:'CHINESE ANIMATION', 日漫:'ANIME'};
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const escape = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const colour = rgb => '#' + rgb.map(c => clamp(Math.round(c),0,255).toString(16).padStart(2,'0')).join('');
const mix = (a,b,t) => a.map((v,i) => v + (b[i] - v)*t);
const uri = b => 'data:image/jpeg;base64,' + b.toString('base64');
const image = (src,x,y,w,h,attrs='') => `<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="${src}" ${attrs}/>`;
const fill = (c, a=1) => `<rect width="1920" height="1080" fill="${c}" opacity="${a}"/>`;

// 量化色块按面积、饱和度、亮度评分，避开黑边和高光。
async function extractThemeColor(src) {
  const bins = new Map();
  if (src) {
    const pixels = await sharp(src).resize(48,48).removeAlpha().toColourspace('srgb').raw().toBuffer();
    for (let i=0; i<pixels.length; i+=3) {
      const rgb = [pixels[i],pixels[i+1],pixels[i+2]];
      const high = Math.max(...rgb), low = Math.min(...rgb), sat = high-low;
      if (high<50 || low>211 || sat<28) continue;
      const key = rgb.map(n=>n>>5).join('');
      const bin = bins.get(key) || {sum:[0,0,0], count:0, score:0};
      bin.score += sat * (1-Math.abs(155-high)*0.004);
      rgb.forEach((v,j)=>bin.sum[j]+=v); bin.count++; bins.set(key,bin);
    }
  }
  const best = [...bins.values()].sort((a,b)=>b.score-a.score)[0];
  const [r,g,b] = best ? best.sum.map(v=>Math.round(v/best.count)) : [54,89,145];
  return {r,g,b};
}

// 不重复填满格子。先解码较小的副本作指纹，坏图不占用名额。
async function artwork(items, count, sceneCount) {
  const posters = [], seen = new Set(), fingerprints = new Set();
  const scenes = [], seenScenes = new Set(), sceneFingerprints = new Set();
  for (const item of items) {
    if (scenes.length<sceneCount && item.backdropPath && !seenScenes.has(item.backdropPath) && seenScenes.size<40) {
      seenScenes.add(item.backdropPath);
      try {
        const m = await sharp(item.backdropPath).metadata();
        if (m.width/m.height >= 1.24) {
          const thumb = await sharp(item.backdropPath).rotate().resize(24,14).removeAlpha().raw().toBuffer();
          const key = thumb.toString('base64');
          if (!sceneFingerprints.has(key)) {
            const src=await sharp(item.backdropPath).rotate().resize(W,H,{position:'attention'}).jpeg({quality:93}).toBuffer();
            scenes.push(src);
            sceneFingerprints.add(key);
          }
        }
      } catch { /* 继续查找下一张横图 */ }
    }
    if (posters.length<count && item.posterPath && !seen.has(item.posterPath) && seen.size<80) {
      seen.add(item.posterPath);
      try {
        const thumb = await sharp(item.posterPath).rotate().resize(12,18).removeAlpha().raw().toBuffer();
        const id = thumb.toString('base64');
        if (fingerprints.has(id)) continue;
        const buf = await sharp(item.posterPath).rotate().resize(720,1080,{position:'attention'}).jpeg({quality:94}).toBuffer();
        fingerprints.add(id); posters.push(buf);
      } catch { /* 无法解码的文件不参与排版 */ }
    }
    if (scenes.length>=sceneCount && posters.length>=count) break;
  }
  return {posters,scenes};
}

// 文字独立成层。用内置字体的实际墨迹边界测量，避免依赖 NAS 的系统字体。
async function textBitmap(s, size, maxWidth, serif, sub=false, ink='#ffffff') {
  const font = serif ? serifFamily : `${sans.family} Bold`;
  const fontfile = serif ? serifFile : sans.file;
  const spacing = sub ? 8200 : 1550;
  const {data,info} = await sharp({text:{text:`<span foreground="${ink}" letter_spacing="${spacing}">${escape(s)}</span>`,
    font:`${font} ${size}`, fontfile, dpi:72, rgba:true}}).png().toBuffer({resolveWithObject:true});
  const width = Math.min(maxWidth,info.width);
  const height = Math.round(info.height*width/info.width);
  return {input:width===info.width?data:await sharp(data).resize(width,height).png().toBuffer(),width,height};
}
function splitTitle(s,limit) {
  const chars = Array.from(s);
  const weight = ch => /[\x00-\x7f]/.test(ch) ? 0.6 : 1;
  const widths = chars.map(weight), total = widths.reduce((a,b)=>a+b,0);
  if (total<=limit) return [s];
  let best=Infinity, cut=1, used=0;
  for (let i=1;i<chars.length;i++) {
    used+=widths[i-1];
    const left=chars.slice(0,i).join(''), right=chars.slice(i).join('');
    let score=Math.abs(total/2-used);
    if (/\s$/.test(left) || /^(电影|剧集|电视剧|纪录片|精选|合集|动画|动漫)/.test(right)) score-=0.85;
    if (/[a-z\d]$/i.test(left) && /^[a-z\d]/i.test(right)) score+=3;
    if (score<best) { best=score; cut=i; }
  }
  return [chars.slice(0,cut).join('').trim(),chars.slice(cut).join('').trim()].filter(Boolean);
}
// 标题安全区按模板独立定义。文字最终由 Pango 实测，而非按字符数直接裁切。
const titleBoxes = {
  petals:   {center:true, cy:167, width:1660, size:155, limit:11, gap:26, sub:44, paper:true},
  diagonal: {x:142, width:680, size:258, limit:4, gap:48, sub:60},
  columns:  {x:94, width:575, size:213, limit:4, mark:true},
  grid:     {x:124, width:655, size:218, limit:4, mark:true},
  cards:    {x:138, width:738, size:230, limit:5},
  showcase: {x:98, cy:236, width:1100, size:168, limit:8, gap:32},
  triptych: {x:102, width:500, size:203, limit:4, gap:38, sub:46},
  backdrop: {x:119, width:925, size:208, limit:6, bottom:125},
  center:   {center:true,width:1520,size:240,limit:10,sub:62,gap:54},
  filmstrip:{x:150, width:445, size:175, limit:3, gap:35, sub:41, paper:true},
  mosaic:   {x:120, width:1210, size:184, limit:7, bottom:92},
  duotone:  {x:126, width:740, size:220, limit:5, sub:52},
};
async function lettering(name, opts, style, palette) {
  const title=String(opts.zhName || name).replace(/\s+/g,' ').trim().slice(0,64) || '影视';
  const subtitle=opts.showEnglish===false ? '' : String(opts.enName || (Object.hasOwn(EN,title)?EN[title]:'')).replace(/\s+/g,' ').trim().slice(0,72);
  const box=titleBoxes[style];
  const lines=splitTitle(title,box.limit);
  const size=lines.length===1 ? box.size : Math.min(box.size, style==='petals'?96:style==='showcase'?137:164);
  const ink=box.paper?palette.dark:'#ffffff';
  const pieces=[];
  for(const line of lines) pieces.push(await textBitmap(line,size,box.width,opts.font==='serif',false,ink));
  const gap=Math.round(size*.16), extra=box.gap||44;
  const sub=subtitle && await textBitmap(subtitle,box.sub||50,box.width-(box.mark?35:0),false,true,ink);
  const height=pieces.reduce((n,p)=>n+p.height,0)+gap*(pieces.length-1)+(sub?extra+sub.height:0);
  let y=box.bottom ? H-box.bottom-height : Math.round((box.cy||H/2)-height/2);
  const layers=[];
  for (const piece of [...pieces,...(sub?[sub]:[])]) {
    if(piece===sub) y+=extra-gap;
    let x=box.center ? Math.round((W-piece.width)/2) : box.x;
    if(piece===sub && box.mark) {
      layers.push({input:{create:{width:10,height:sub.height+4,channels:4,background:palette.accent}},left:x,top:y-2});
      x+=35;
    }
    layers.push({input:piece.input,left:x,top:y});
    y+=piece.height+gap;
  }
  return sharp({create:{width:W,height:H,channels:4,background:'#00000000'}}).composite(layers).png().toBuffer();
}
function card(src,id,x,y,w,angle,dim=0,shadow=true,ratio=1.5) {
  const h=w*ratio, rect=`x="${-w/2}" y="${-h/2}" width="${w}" height="${h}" rx="${w*.063}"`;
  return `<g transform="translate(${x} ${y}) rotate(${angle})">
    <clipPath id="c${id}"><rect ${rect}/></clipPath>
    ${shadow?`<rect ${rect} fill="#100f16" opacity=".55" filter="url(#shadow)"/>`:''}
    ${image(src,-w/2,-h/2,w,h,`clip-path="url(#c${id})"`)}
    <rect ${rect} fill="black" fill-opacity="${dim}" stroke="white" stroke-opacity=".32" stroke-width="2"/></g>`;
}
function stack(p) {
  // 第一张永远正放，后层对称旋出，避免标题斜切进卡面。
  let out='';
  if(p[2]) out+=card(p[2],2,1501,547,526,15,.34);
  if(p[1]) out+=card(p[1],1,1268,547,526,-14,.18);
  return out+card(p[0],0,1380,540,564,0,0,true,1.42);
}
function petals(p) {
  const n=p.length;
  const slots=[
    [[960,750,548,0]],
    [[736,815,545,-11],[1184,815,545,11]],
    [[960,794,578,0],[543,893,542,-19],[1377,893,542,19]],
    [[782,808,548,-5],[1138,808,548,5],[420,963,516,-23],[1500,963,516,23]],
    [[960,783,573,0],[622,876,538,-13],[1298,876,538,13],[320,1032,505,-26],[1600,1032,505,26]],
  ][n-1];
  return slots.map(([x,y,w,rot],i)=>card(p[i],i,x,y,w,rot,i*.034)).reverse().join('');
}
function wall(p,upright) {
  const cols=p.length>=(upright?6:9) ? 3 : 2;
  const rows=Math.floor(p.length/cols);
  const w=upright?(cols===2?588:404):rows===4?345:rows===3?370:448;
  const gap=upright?5:21;
  const cx=upright ? 750+(cols*(w+gap)-gap)/2 : 1512;
  const cells=Array.from({length:rows*cols},(_,i)=>[
    (i%cols-(cols-1)/2)*(w+gap),
    (Math.floor(i/cols)-(rows-1)/2)*(w*1.5+gap),
  ]);
  // 保证最新素材出现在画面中央，边缘允许自然出血。
  cells.sort((a,b)=>Math.hypot(...a)-Math.hypot(...b));
  let out=`<g transform="translate(${cx} 540) rotate(${upright?0:14})">`;
  for(const [i,[x,y]] of cells.entries()) {
    out+=upright?image(p[i],x-w/2,y-w*.75,w,w*1.5):card(p[i],i,x,y,w,0,Math.abs(y)*.00016,false);
  }
  return out+'</g>';
}
function mosaic(p) {
  const cols=p.length>=24?8:p.length>=18?6:p.length>=12?6:p.length>=10?5:4;
  const rows=p.length>=18?3:2;
  const w=W/cols, h=H/rows;
  let out='';
  for(let i=0;i<cols*rows;i++) out+=image(p[i],i%cols*w,Math.floor(i/cols)*h,w+1,h+1);
  return out+fill('url(#bottom)')+fill('url(#soft)');
}
function ticket(p,{paper,dark,accent}) {
  const notch=`M100 128H622a34 34 0 0 0 68 0H1820Q1860 128 1860 168V912Q1860 952 1820 952H690a34 34 0 0 0 -68 0H100Q60 952 60 912V168Q60 128 100 128Z`;
  let out=`<path d="${notch}" fill="${dark}" filter="url(#shadow)"/><path d="${notch}" fill="${paper}"/>
    <path d="M656 180V900" stroke="${dark}" stroke-opacity=".4" stroke-dasharray="12 14" stroke-width="4"/>
    <rect x="704" y="200" width="1110" height="680" rx="17" fill="${dark}"/>
    <path d="M150 274H563M150 793H563" stroke="${dark}" stroke-opacity=".35" stroke-width="3"/>
    <circle cx="164" cy="223" r="17" fill="${accent}"/>`;
  for(let i=0;i<25;i++) for(const y of [222,841]) out+=`<rect x="${727+i*43.5}" y="${y}" width="21" height="17" rx="3" fill="${paper}" opacity=".85"/>`;
  for(let x=149;x<563;x+=9) out+=`<rect x="${x}" y="836" width="${1+(x*13)%7}" height="46" fill="${dark}"/>`;
  const w=(1078-10*(p.length-1))/p.length;
  return out+p.map((u,i)=>image(u,720+i*(w+10),262,w,556)).join('');
}
function ribbon(p) {
  const w=336,gap=25,start=(W-(p.length*w+(p.length-1)*gap))/2;
  return p.map((s,i)=>card(s,i,start+w/2+i*(w+gap),765,w,0,0,true,1.48)).join('');
}
function triptych(scenes,posters,dark) {
  // 三幕横幅取不同影片的剧照；只有竖版海报时改用并列分镜，避免截断人物。
  if(scenes.length>=3) {
    return scenes.map((src,i)=>image(uri(src),638,366*i,1282,348)).join('')+fill('url(#soft)',.78);
  }
  return posters.slice(0,3).map((src,i)=>image(src,735+i*400,0,386,H)).join('')+
    fill('url(#soft)',.69)+fill(dark,.06);
}
function makePalette(rgb,style,manual) {
  // 自动模式保留海报色，同时给不同版式一个独立的色彩基调；手选颜色不偏色。
  const tones={petals:[244,149,139],diagonal:[86,48,140],columns:[154,109,38],grid:[27,85,91],
    cards:[111,59,135],showcase:[36,44,55],triptych:[28,53,79],center:[7,129,135],duotone:[62,75,178]};
  if(!manual && tones[style]) rgb=mix(rgb,tones[style],.62);
  const dark=colour(mix(rgb,[7,11,22],.79));
  const light=colour(mix(rgb,[238,246,255],.37));
  const paper=colour(mix(rgb,[255,249,236],.87));
  const accent=manual?light:style==='filmstrip'?'#d85c37':'#aaf4ce';
  const opposite=manual?mix(rgb,[246,234,254],.52):[106,201,202];
  const secondary=colour(opposite);
  const hue=colour(rgb);
  return {dark,light,paper,accent,secondary,hue};
}
function definitions({dark,light,paper,secondary,hue}) {
  return `<defs>
    <linearGradient id="base" x2="1" y2=".5"><stop stop-color="${dark}"/><stop offset="1" stop-color="${hue}"/></linearGradient>
    <linearGradient id="pearl" x2="1" y2=".7"><stop stop-color="${light}"/><stop offset=".49" stop-color="${paper}"/><stop offset="1" stop-color="${secondary}"/></linearGradient>
    <radialGradient id="glow" cx=".73" cy=".34" r=".69"><stop stop-color="${light}" stop-opacity=".76"/><stop offset="1" stop-color="${light}" stop-opacity="0"/></radialGradient>
    <linearGradient id="left"><stop stop-color="${dark}"/><stop offset=".31" stop-color="${dark}" stop-opacity=".84"/><stop offset=".77" stop-color="${dark}" stop-opacity=".03"/></linearGradient>
    <linearGradient id="soft"><stop stop-color="${dark}" stop-opacity=".85"/><stop offset=".72" stop-color="${dark}" stop-opacity="0"/></linearGradient>
    <linearGradient id="bottom" x2="0" y2="1"><stop offset=".17" stop-color="${dark}" stop-opacity="0"/><stop offset="1" stop-color="#050812" stop-opacity=".96"/></linearGradient>
    <filter id="shadow" x="-45%" y="-35%" width="190%" height="200%"><feGaussianBlur stdDeviation="28"/><feOffset dy="24"/></filter>
  </defs>`;
}
async function compose(lib,opts) {
  let style=normalizeStyle(opts.style);
  const {posters,scenes}=await artwork(lib.items,SLOTS[style],style==='triptych'?3:1);
  const wide=scenes[0], src=wide||posters[0];
  if (!posters.length && !['center','backdrop','duotone','diagonal','triptych'].includes(style)) style=wide?'backdrop':'center';
  if (style==='mosaic' && posters.length<8) style='grid';
  if (style==='filmstrip' && posters.length===1) style='cards';
  if (['grid','columns'].includes(style) && posters.length<4) style='cards';
  if (style==='showcase' && posters.length<2) style=wide?'backdrop':'cards';
  if (style==='triptych' && scenes.length<3 && posters.length<3) style=wide?'backdrop':'cards';
  if (!src) style='center';
  const manual=/^#[0-9a-f]{6}$/i.test(opts.color);
  const {r,g,b}=await extractThemeColor(src);
  const rgb=manual ? opts.color.slice(1).match(/../g).map(s=>parseInt(s,16)) : [r,g,b];
  const palette=makePalette(rgb,style,manual);
  const {dark,light,hue}=palette;
  const p=posters.map(uri);
  let layers=fill('url(#base)');
  if(['backdrop','duotone','showcase','diagonal'].includes(style)) {
    const width=wide||style==='showcase'?W:1150;
    let hero=sharp(src).resize(width,H,{position:'attention'});
    if(style==='duotone') hero=hero.tint(light).linear(1.16,-21);
    layers+=image(uri(await hero.jpeg({quality:94}).toBuffer()),W-width,0,width,H);
    if(style==='diagonal') {
      layers+=`<path d="M0 0H1130L856 1080H0Z" fill="${light}" opacity=".8"/>
        <path d="M0 0H1106L832 1080H0Z" fill="url(#base)"/><path d="M0 0H1106L832 1080H0Z" fill="${dark}" opacity=".32"/>`;
    } else {
      if(!wide && width<W) layers+=`<rect x="${W-width-1}" width="${width+1}" height="1080" fill="url(#left)"/>`;
      if(style==='showcase') layers+=fill('url(#soft)')+fill('url(#bottom)')+fill(dark,.15)+ribbon(p);
      if(style==='backdrop') layers+=fill('url(#soft)',.75)+fill('url(#bottom)');
      if(style==='duotone') layers+=fill(hue,.18)+fill('url(#left)')+fill('url(#bottom)',.25);
    }
  } else if(style==='triptych') layers+=triptych(scenes,p,dark);
  else if(style==='mosaic') layers+=mosaic(p);
  else {
    if(src && normalizeBackground(opts.background)==='blur') {
      const sigma=clamp(Number(opts.blur)||26,8,64);
      const bg=await sharp(wide||posters[1]||src).resize(960,540).blur(sigma/2).modulate({brightness:.84,saturation:1.13}).jpeg().toBuffer();
      layers+=image(uri(bg),0,0,W,H,'opacity=".62"');
    }
    layers+=fill('url(#glow)');
    if(style==='petals') layers+=fill('url(#pearl)',.89)+petals(p);
    if(style==='center') layers+=fill(hue,.56)+fill(dark,.29)+`<rect x="62" y="62" width="1796" height="956" rx="6" fill="none" stroke="white" stroke-opacity=".38" stroke-width="3"/>`;
    if(style==='filmstrip') layers+=ticket(p,palette);
    if(style==='cards') layers+=fill('url(#left)')+stack(p);
    if(style==='grid') layers+=fill('url(#left)')+wall(p,false);
    if(style==='columns') layers+=fill('url(#soft)')+wall(p,true);
  }
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${definitions(palette)}${layers}</svg>`;
  return {art:await sharp(Buffer.from(svg)).png().toBuffer(),title:await lettering(lib.name,opts,style,palette),style};
}
async function generateLibraryBanner(lib,opts={}) {
  const {art,title}=await compose(lib,opts);
  return sharp(art).composite([{input:title}]).png().toBuffer();
}
async function makeAnimatedGif(art,opts={}) {
  const width=opts.width||960, height=Math.round(width*H/W), frames=opts.frames||24;
  const enc=GIFEncoder();
  const title=opts.title && await sharp(opts.title).resize(width,height).png().toBuffer();
  const base=await sharp(art).resize(W,H).ensureAlpha().raw().toBuffer();
  for(let i=0;i<frames;i++) {
    const zoom=1+.022*(1-Math.cos(2*Math.PI*i/frames));
    const w=Math.round(W/zoom), h=Math.round(H/zoom);
    const frame=sharp(base,{raw:{width:W,height:H,channels:4}}).extract({left:(W-w)>>1,top:(H-h)>>1,width:w,height:h}).resize(width,height);
    if(title) frame.composite([{input:title}]);
    const data=await frame.raw().toBuffer();
    const palette=quantize(data,256);
    enc.writeFrame(applyPalette(data,palette),width,height,{palette,delay:Math.round(4000/frames),repeat:0});
  }
  enc.finish(); return Buffer.from(enc.bytes());
}
async function encodeCover(png,format) {
  const ext=normalizeFormat(format);
  const buffer=ext==='gif'?await makeAnimatedGif(png):ext==='png'?png:await sharp(png).toFormat(ext==='jpg'?'jpeg':ext,{quality:93}).toBuffer();
  return {buffer,ext,format:ext};
}
async function renderCover(lib,opts={},format='png') {
  const {art,title,style}=await compose(lib,opts);
  const encoded=format==='gif'?{buffer:await makeAnimatedGif(art,{title}),ext:'gif',format:'gif'}:
    await encodeCover(await sharp(art).composite([{input:title}]).png().toBuffer(),format);
  return {...encoded,style,width:format==='gif'?960:W,height:format==='gif'?540:H};
}
module.exports={generateLibraryBanner,renderCover,extractThemeColor,resolveFontDir,makeAnimatedGif,encodeCover,normalizeFormat,normalizeStyle,normalizeBackground,FORMATS,STYLES,BACKGROUNDS};
