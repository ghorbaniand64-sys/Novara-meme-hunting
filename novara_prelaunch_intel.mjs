import fs from 'node:fs/promises';
import path from 'node:path';

const VERSION = 'NOVARA-PRELAUNCH-INTEL-V1.0.0-SOLANA-TON';
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const STATE_FILE = path.join(ROOT, process.env.PRELAUNCH_STATE_FILE || 'data/prelaunch_intel_state.json');
const CFG = {
  token: process.env.TELEGRAM_TOKEN || '', chat: process.env.NOVARA_CHAT_ID || '',
  maxAlerts: Math.max(1, Math.min(20, Number(process.env.PRELAUNCH_MAX_ALERTS_PER_RUN || 8))),
  upcomingHours: Math.max(1, Math.min(24*30, Number(process.env.PRELAUNCH_UPCOMING_HOURS || 24*14))),
  minScore: Math.max(20, Math.min(100, Number(process.env.PRELAUNCH_MIN_SCORE || 55))),
  rssUrls: [...new Set([
    'https://www.tonstarter.com/rss',
    'https://news.google.com/rss/search?q=(TON+OR+Solana)+(upcoming+token+launch+OR+presale+OR+IDO+OR+TGE)&hl=en-US&gl=US&ceid=US:en',
    ...(process.env.NOVARA_PRELAUNCH_RSS_URLS || '').split(/[;,\n]/).map(x=>x.trim()).filter(Boolean)
  ])].slice(0,20),
  metaplex: process.env.METAPLEX_UPCOMING_ENABLED !== 'false'
};
const esc = v => String(v ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const asTime = v => { if(!v) return null; const n=Number(v); if(Number.isFinite(n) && n>0) return n<1e12?n*1000:n; const d=Date.parse(String(v)); return Number.isFinite(d)?d:null; };
async function get(url, timeout=15000) {
  const c=new AbortController(), t=setTimeout(()=>c.abort(),timeout);
  try { const r=await fetch(url,{headers:{accept:'application/json, application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8','user-agent':'NOVARA-Prelaunch-Observer/1.0'},signal:c.signal}); if(!r.ok) throw new Error(`HTTP ${r.status} ${url}`); return {text:await r.text(),type:r.headers.get('content-type')||''}; }
  finally { clearTimeout(t); }
}
async function send(text) {
  if(!CFG.token||!CFG.chat) throw new Error('TELEGRAM_TOKEN or NOVARA_CHAT_ID missing');
  const r=await fetch(`https://api.telegram.org/bot${CFG.token}/sendMessage`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:CFG.chat,text,parse_mode:'HTML',disable_web_page_preview:true})});
  const j=await r.json(); if(!r.ok||!j.ok) throw new Error(j.description||'Telegram send failed'); return j.result;
}
async function load(){try{const x=JSON.parse(await fs.readFile(STATE_FILE,'utf8'));return {seen:x.seen||{},lastRun:x.lastRun||null};}catch{return {seen:{},lastRun:null};}}
async function save(s){await fs.mkdir(path.dirname(STATE_FILE),{recursive:true});await fs.writeFile(STATE_FILE,JSON.stringify(s,null,2)+'\n');}
function decode(s=''){return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]+>/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/\s+/g,' ').trim();}
function tag(block,name){const m=block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`,'i'));return m?decode(m[1]):'';}
function parseFeed(xml,url){
  const blocks=[...xml.matchAll(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi)].map(x=>x[0]);
  return blocks.map((b,i)=>{
    const title=tag(b,'title'), desc=tag(b,'description')||tag(b,'summary')||tag(b,'content:encoded');
    const linkTag=b.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i);
    const link=tag(b,'link')||linkTag?.[1]||tag(b,'guid')||url;
    const date=tag(b,'pubDate')||tag(b,'published')||tag(b,'updated')||tag(b,'dc:date');
    return {id:tag(b,'guid')||link||`${url}#${i}`,title,description:desc,link,publishedAt:asTime(date),source:url};
  }).filter(x=>x.title||x.description);
}
function scoreText(item){
  const text=`${item.title} ${item.description}`.toLowerCase(); let score=0;
  if(/presale|pre-sale|upcoming|launch date|launching|launchpad|token sale|ido|ico|tge|jetton|memecoin|meme coin/.test(text)) score+=25;
  if(/solana|\bton\b|jetton|pump\.fun|metaplex/.test(text)) score+=15;
  if(/202[6-9]|20[3-9][0-9]|utc|countdown|starts? in|opens? at|start time|launch time/.test(text)) score+=15;
  if(/https?:\/\//.test(item.description)||item.link) score+=10;
  if(/audit|verified|doxxed|locked liquidity|vesting|kyc/.test(text)) score+=10;
  if(/guaranteed profit|100x|risk.?free|send .*ton|connect wallet now|claim now/.test(text)) score-=30;
  return Math.max(0,Math.min(100,score));
}
function upcoming(item){
  const t=`${item.title} ${item.description}`.toLowerCase();
  return /upcoming|presale|pre-sale|launchpad|launching|token sale|ido|ico|tge|jetton|launch date|launch time|coming soon/.test(t);
}
function build(item){
  const when=item.startTime?new Intl.DateTimeFormat('fa-IR-u-nu-latn',{timeZone:'Asia/Tehran',dateStyle:'medium',timeStyle:'short'}).format(new Date(item.startTime))+' (ایران)': 'زمان دقیق عرضه اعلام نشده';
  const socials=[item.website,item.x,item.telegram,item.discord].filter(Boolean).slice(0,4);
  return ['🛰️ <b>NOVARA | PRE-LAUNCH RADAR</b>','━━━━━━━━━━━━━━━━━━',`🪙 <b>${esc(item.name||item.title||'پروژه در آستانه عرضه')}</b>`,
    `⛓️ شبکه: <b>${esc(item.chain||'نامشخص')}</b>`,`📊 امتیاز شواهد عمومی: <b>${item.score}/100</b>`,`🕒 زمان شروع اعلام‌شده: <b>${esc(when)}</b>`,
    `🧭 وضعیت: <b>${esc(item.status||'پیش از عرضه؛ هنوز ایجاد توکن تأیید نشده')}</b>`,
    item.symbol?`🔖 نماد: <b>${esc(item.symbol)}</b>`:null,
    item.address?`🧾 شناسه کمپین: <code>${esc(item.address)}</code>`:null,
    socials.length?`🔗 لینک‌ها: ${socials.map(x=>`<a href="${esc(x)}">${esc(new URL(x).hostname)}</a>`).join(' | ')}`:null,
    item.link?`📎 منبع: <a href="${esc(item.link)}">مشاهده اطلاعیه</a>`:null,
    '', '⚠️ این هشدار بر اساس اطلاعات عمومی پیش از عرضه است؛ ایجاد توکن و امکان معامله هنوز مستقلانه تأیید نشده است.',
    '🔒 فقط رصد و اطلاع‌رسانی | بدون خرید و سفارش خودکار'].filter(Boolean).join('\n');
}
async function fetchMetaplex(){
  if(!CFG.metaplex) return [];
  const url='https://api.metaplex.com/v1/launches?status=upcoming&network=solana-mainnet';
  const {text}=await get(url); const p=JSON.parse(text); const rows=Array.isArray(p)?p:(p.data||[]);
  return rows.map(x=>{const l=x.launch||x, t=x.baseToken||{};return {
    id:`metaplex:${l.genesisAddress||l.launchPage||t.address||JSON.stringify(l).slice(0,80)}`,
    title:`${t.name||'Upcoming Solana launch'}${t.symbol?` ($${t.symbol})`:''}`,
    name:t.name||'Upcoming Solana launch',symbol:t.symbol||'',chain:'Solana',status:`${l.status||'upcoming'} / ${l.type||'launch'}`,
    startTime:l.startTime,link:l.launchPage||'https://metaplex.com',address:l.genesisAddress||null,
    website:x.website||null,x:x.socials?.x||null,telegram:x.socials?.telegram||null,discord:x.socials?.discord||null,
    description:t.description||'',source:'METAPLEX_GENESIS_UPCOMING',score:Math.min(100,70+(l.verified?15:0)+(l.spotlight?5:0)),
    scheduled:true
  };}).filter(x=>{const t=asTime(x.startTime);return t&&t>Date.now()-5*60000&&t<Date.now()+CFG.upcomingHours*3600000;});
}
async function fetchRss(){
  const all=[];
  for(const url of CFG.rssUrls){try{const {text}=await get(url);const rows=parseFeed(text,url);for(const r of rows){if(!upcoming(r))continue;const score=scoreText(r);if(score<CFG.minScore)continue;all.push({...r,chain:/ton|jetton|tonstarter/i.test(`${url} ${r.title} ${r.description}`)?'TON':'نامشخص',score,source:'PUBLIC_RSS_ANNOUNCEMENT'});}}catch(e){console.warn(`[RSS_SOURCE_ERROR] ${url} ${e.message}`);}}
  return all;
}
async function main(){
  const state=await load(); let metaplex=[],rss=[]; const stats={sent:0,duplicates:0,errors:0};
  console.log(`${VERSION} — START`);
  try{metaplex=await fetchMetaplex();console.log(`[METAPLEX_UPCOMING] rows=${metaplex.length}`);}catch(e){console.warn(`[METAPLEX_ERROR] ${e.message}`);}
  rss=await fetchRss();console.log(`[PUBLIC_RSS] feeds=${CFG.rssUrls.length} candidates=${rss.length}`);
  const candidates=[...metaplex,...rss].sort((a,b)=>(b.score||0)-(a.score||0));
  for(const item of candidates){const id=String(item.id||item.link||`${item.source}:${item.title}`);if(state.seen[id]){stats.duplicates++;continue;}if(stats.sent>=CFG.maxAlerts)break;
    try{item.startTime=asTime(item.startTime);await send(build(item));state.seen[id]={at:Date.now(),source:item.source,score:item.score};stats.sent++;console.log(`[PRELAUNCH_ALERT_SENT] source=${item.source} score=${item.score} title=${String(item.title).slice(0,70)}`);}catch(e){stats.errors++;console.error(`[PRELAUNCH_ALERT_ERROR] ${e.message}`);}
  }
  const cutoff=Date.now()-90*86400000;for(const [k,v] of Object.entries(state.seen))if(Number(v.at||0)<cutoff)delete state.seen[k];
  state.lastRun=Date.now();await save(state);
  console.log(`[PRELAUNCH_SUMMARY] metaplex=${metaplex.length} rss=${rss.length} sent=${stats.sent} duplicates=${stats.duplicates} errors=${stats.errors}`);
}
if(process.env.PRELAUNCH_SELF_TEST==='1'){
  const sample='<rss><channel><item><title>Upcoming TON Jetton Presale</title><description>Token launch date 2027</description><link>https://example.org</link><pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>';
  const rows=parseFeed(sample,'https://example.org/feed');
  if(rows.length!==1||!upcoming(rows[0])||scoreText(rows[0])<20)throw new Error('RSS parser self-test failed');
  console.log('PRELAUNCH_SELF_TEST_OK');
}else main().catch(e=>{console.error('[FATAL]',e);process.exitCode=1;});
