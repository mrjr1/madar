// Conteúdo BOALI · Boali & co — teste de rota: roda a página real do app (index.html + core.js) com uma rota do Apple Maps
// uso: node sim.js <pasta do repo> <rota.json> [-v]
// Precisa do jsdom fora do repo:  mkdir -p /tmp/jsd && cd /tmp/jsd && npm i jsdom  &&  NODE_PATH=/tmp/jsd/node_modules node scripts/sim-rota.js . rota.json
const {JSDOM}=require('jsdom'), fs=require('fs'), path=require('path');
const repo=path.resolve(process.argv[2]), file=process.argv[3], verbose=process.argv.includes('-v');
const C=require(path.join(repo,'core.js')), route=JSON.parse(fs.readFileSync(file,'utf8'));
const ref=C.navBuild(route), last=ref.pts[ref.pts.length-1];
let html=fs.readFileSync(path.join(repo,'index.html'),'utf8').replace('<script src="capacitor.js"></script>','').replace('<script src="core.js"></script>','<script>'+fs.readFileSync(path.join(repo,'core.js'),'utf8')+'</script>');
const says=[], pods=[]; let bgCb=null, errors=[];
const stub=(extra)=>new Proxy(extra||{},{get:(t,k)=>k in t?t[k]:(k==='then'?undefined:()=>Promise.resolve({}))});
const plugs={ VoiceAlert:stub({speak:o=>{says.push(o.text);return Promise.resolve()},voices:()=>Promise.resolve({voices:[]})}),
  BackgroundGeolocation:stub({addWatcher:(o,cb)=>{bgCb=cb;return Promise.resolve('w1')}}),
  Tripper:stub({setScreen:o=>{pods.push(o.bytes||null);return Promise.resolve()}}),
  Route:stub({route:()=>Promise.resolve(route)}) };
const dom=new JSDOM(html,{runScripts:'dangerously',url:'https://x.test/',pretendToBeVisual:true,beforeParse(w){
  w.fetch=()=>Promise.reject(new Error('offline')); w.scrollTo=()=>{}; w.console.warn=()=>{}; w.console.log=()=>{};
  w.localStorage.setItem('radar-sp-fav',JSON.stringify([{name:'Destino',address:'',lat:last[0],lng:last[1]}]));
  w.localStorage.setItem('radar-sp-opts',JSON.stringify({oTrip:true,oAuto:false}));
  w.Capacitor={isNativePlatform:()=>true,registerPlugin:n=>plugs[n]||stub()};
}});
const w=dom.window, $=id=>w.document.getElementById(id);
w.addEventListener('error',e=>errors.push(e.message));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const ORD={primeira:1,segunda:2,terceira:3,quarta:4,quinta:5,sexta:6,'sétima':7,oitava:8,nona:9};
const exitOf=t=>{t=t.toLowerCase(); const m=t.match(/(\d+)\s*[ªaº.]?\s*saída/)||t.match(/saída\s*(\d+)/); if(m) return +m[1]; for(const k in ORD) if(t.includes(k)) return ORD[k]; return 0;};
(async()=>{
  await sleep(200);
  const chip=$('favChips')&&$('favChips').querySelector('button'); if(!chip){console.log('FALHA: sem botão de favorito na página');process.exit(1);}
  chip.click(); await sleep(50);
  if(!bgCb){console.log('FALHA: o GPS não foi ligado ao escolher o destino');process.exit(1);}
  let t=Date.now(); const rows=[]; const v=10; // 36 km/h, uma leitura por segundo
  for(let s=0; s<=ref.total+5; s+=v){
    const p=C.navPoint(ref,s), h=s<ref.total-10?C.navBearing(ref,s,s+8):0; t+=1000;
    const nS=says.length;
    bgCb({latitude:p[0],longitude:p[1],accuracy:5,speed:v,bearing:h,time:t}); await sleep(s===0?60:1);
    const pod=pods.length?pods[pods.length-1]:null;
    rows.push({s,arw:$('navArw').textContent,dist:$('navDist').textContent,txt:$('navTxt').textContent,hidden:$('navBox').hidden,pod,says:says.slice(nS)});
  }
  await sleep(50);
  const hx=b=>b?b.slice(0,8).map(x=>x.toString(16).padStart(2,'0')).join(' '):'(relógio)';
  if(verbose) rows.forEach(r=>console.log(r.s,'|',r.arw,r.dist,'|',r.txt,'|',hx(r.pod),r.says.length?'| VOZ: '+r.says.join(' / '):''));
  const fails=[], out=[];
  ref.man.forEach((m,k)=>{
    const prev=k?ref.man[k-1].at:0;
    // amostras em que esta manobra é a próxima: depois de passar a anterior e até 12 m depois dela
    const mine=rows.filter(r=>r.s>prev+13 && r.s<=m.at-1 && !r.hidden);
    const lastRow=mine[mine.length-1], firstRow=mine[0];
    const isRb=/rotatória|rotunda/i.test(m.text), ex=isRb?exitOf(m.text):0;
    let ok=true; const why=[];
    if(!mine.length){ if(m.at-prev>26 && !(m.last && m.at-prev<45)){ok=false;why.push('nunca apareceu no cartão');} } // destino logo depois da última curva: a chegada é anunciada direto
    else{
      const wrongTxt=mine.filter(r=>r.txt!==m.text); if(wrongTxt.length){ok=false;why.push('cartão mostrou outro texto em '+wrongTxt.length+' de '+mine.length+' leituras (ex.: "'+wrongTxt[0].txt+'" aos '+wrongTxt[0].s+' m)');}
      const wrongPod=mine.filter(r=>!r.pod||r.pod[2]!==m.icon); if(wrongPod.length){ok=false;why.push('Pod com outro ícone em '+wrongPod.length+' leituras (ex.: '+hx(wrongPod[0].pod)+')');}
      const d=lastRow.pod?((lastRow.pod[3]<<8)|lastRow.pod[4])*(lastRow.pod[5]===2?100:1):-1, real=m.at-lastRow.s;
      if(lastRow.pod && Math.abs(d-real)>Math.max(15,real*0.12)){ok=false;why.push('distância no Pod '+d+' m, real '+Math.round(real)+' m');}
    }
    const spoken=says.some(x=>x===m.text+'.'||x.toLowerCase().includes(m.text.toLowerCase().slice(1)));
    if(!spoken && m.at-prev>40){ok=false;why.push('voz não falou a manobra');}
    const L=/esquerda/i.test(m.text), R=/direita/i.test(m.text);
    if(!isRb && L!==R && Math.abs(m.ang)>=25 && Math.abs(m.ang)<=160 && (m.ang<0)!==L){why.push('aviso (não reprova): texto diz '+(L?'esquerda':'direita')+' e a emenda dos trechos vira '+m.ang+'°; o app segue o texto');}
    if(isRb){ const want=ex?0x31+ex:0x31; if(m.icon!==want){ok=false;why.push('rotatória: ícone '+m.icon.toString(16)+' e o esperado era '+want.toString(16)+' (saída '+ex+')');}
      if(lastRow && ex && lastRow.arw!=='↻'+ex){ok=false;why.push('cartão mostrou "'+lastRow.arw+'" e o esperado era ↻'+ex);} }
    out.push((ok?'OK   ':'FALHA')+' '+String(Math.round(m.at)).padStart(6)+' m | '+String(m.ang).padStart(4)+'° | ícone '+m.icon.toString(16).padStart(2,'0')+' | cartão '+(lastRow?lastRow.arw:'-')+' | '+m.text+(isRb?'  [ROTATÓRIA saída '+(ex||'?')+']':'')+(why.length?'\n        -> '+why.join('; '):''));
    if(!ok) fails.push(k);
  });
  const arrived=says.some(x=>/destino|chegada/i.test(x)) && rows[rows.length-1].hidden;
  console.log('ROTA '+path.basename(file)+' | '+Math.round(ref.total)+' m | '+ref.man.length+' manobras | leitura: '+ref.align+' | rotatórias: '+ref.man.filter(m=>/rotatória|rotunda/i.test(m.text)).length);
  out.forEach(x=>console.log('  '+x));
  console.log('  chegada: '+(arrived?'OK (falou e encerrou a rota)':'FALHA')+' | erros de página: '+(errors.length?errors.join(' ; '):'nenhum'));
  console.log('  VOZ: '+says.join(' | '));
  console.log('  RESULTADO: '+(fails.length||!arrived||errors.length?'FALHOU':'PASSOU'));
  process.exit(0);
})();
