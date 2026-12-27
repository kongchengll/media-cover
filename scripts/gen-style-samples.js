// 离线演示素材：确定性的矢量版画，完全独立于用户的本地媒体与配置。
const path=require('path');
const fs=require('fs');
const gen=require('../backend/lib/covergen');
const sharp=require('../backend/node_modules/sharp');
const samples=path.resolve(__dirname,'../backend/samples');
const styles=path.resolve(__dirname,'../frontend/images/styles');
const palettes=[
 ['#162e42','#f47645','#ffe3aa','#102534'],['#174f57','#b7e0c3','#ffe4ac','#082836'],['#2d294a','#c5889a','#f7dec3','#171b35'],['#afa695','#ffefcc','#e44828','#162934'],
 ['#204364','#8fc4df','#fed194','#0b1c2b'],['#731e22','#ff9664','#ffd29d','#210c18'],['#202532','#b2b7c1','#ffffff','#091526'],['#6d311e','#e7b781','#fff6c4','#2b1d1b'],
 ['#274264','#7ab7b2','#ffe2d1','#041335'],['#571c38','#db758f','#ffecda','#201225'],['#133425','#c1cc95','#fff4cc','#152923'],['#162137','#d6975b','#ffd2a5','#130f1d']
];
function illustration(i,wide=false) {
  let seed=i+434;
  const rnd=()=>((seed=seed*16807%2147483647)/2147483647);
  const [sky,haze,sun,ink]=palettes[i];
  const w=wide?1920:720, cx=wide?1360:300+Math.round(rnd()*138), cy=wide?398:340+Math.round(rnd()*120);
  const repeat=(n,fn)=>Array.from({length:n},(_,k)=>fn(k)).join('');
  const stars=repeat(240,()=>`<circle cx="${rnd()*w}" cy="${rnd()*530}" r="${rnd()*1.8}" opacity="${rnd()}" fill="white"/>`);
  const ridge=(j,y)=>{
    const heights=repeat(130,k=>{const x=k*w/129;return `L${x} ${y-Math.abs(x-cx)*.21+Math.sin(k/14+j*3)*68+Math.sin(k/5+j*35)*22+rnd()*14}`});
    return `<path d="M0 1080${heights}V1080Z" fill="${ink}" opacity="${.22+j*.14}"/>`;
  };
  const trees=repeat(wide?430:145,()=>{
    const x=rnd()*w, d=Math.abs(x-cx)/w, y=1130-d*320, h=44+rnd()*d*480;
    return `<path transform="translate(${x} ${y}) scale(${h/100})" d="M0 -100L-7 -66L-3 -69L-12 -45L-6 -47L-16 -23L-9 -25L-19 0H19L9 -25L16 -23L6 -47L12 -45L3 -69L7 -66Z" fill="${ink}"/>`;
  });
  let body=`<circle cx="${cx}" cy="${cy}" r="${i%3===2?227:163}" fill="${sun}"/>`;
  if(i%3===2) body+=`<g transform="translate(${cx} ${cy}) rotate(-28)">${repeat(26,k=>`<ellipse rx="${420+k*5}" ry="${40+k*2}" fill="none" stroke="${haze}" stroke-opacity="${rnd()}" stroke-width="3"/>`)}</g>`;
  if(i%3===1){body+=repeat(9,k=>`<path d="M${-200+k*49} 1080V${505+k*22}a${495-k*43} ${480-k*41} 0 0 1 ${990-k*86} 0V1080" fill="none" stroke="${ink}" stroke-width="48" opacity="${.15+k*.1}"/>`);}
  body+=repeat(5,k=>ridge(k,555+k*70));
  body+=`<rect y="827" width="${w}" height="253" fill="url(#lake)"/>`;
  body+=repeat(540,()=>{let x=rnd()*w,y=rnd()*253;return `<rect x="${x}" y="${827+y}" width="${rnd()*75}" height="${rnd()*3}" opacity="${rnd()*.45}" fill="${Math.abs(x-cx)<rnd()*130?sun:ink}"/>`});
  body+=trees;
  body+=repeat(7,k=>`<path transform="translate(${cx-152+k*18+rnd()*44} ${cy-35+rnd()*68}) scale(${.45+rnd()*.65})" d="M-12 -4Q-4 -5 0 0 Q7 -9 14 -6 Q6 -5 0 4Z" fill="${ink}"/>`);
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="1080"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset=".59" stop-color="${haze}"/><stop offset="1" stop-color="${sun}"/></linearGradient><linearGradient id="lake" x2="0" y2="1"><stop stop-color="${haze}"/><stop offset="1" stop-color="${ink}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#sky)"/>${stars}${body}</svg>`;
  return Buffer.from(svg);
}
(async()=>{
  fs.mkdirSync(samples,{recursive:true});fs.mkdirSync(styles,{recursive:true});
  const items=[];
  for(let i=0;i<palettes.length;i++) {
    const posterPath=path.join(samples,`${i}.jpg`);
    await sharp(illustration(i)).jpeg({quality:90}).toFile(posterPath);
    const backdropPath=i<3?path.join(samples,i===0?'backdrop.jpg':`scene-${i}.jpg`):null;
    if(backdropPath) await sharp(illustration(i,true)).jpeg({quality:90}).toFile(backdropPath);
    items.push({posterPath,backdropPath});
  }
  for (const style of gen.STYLES) {
    const png=await gen.generateLibraryBanner({name:'电影',items},{style});
    await sharp(png).resize(480,270).png().toFile(path.join(styles,style+'.png'));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
