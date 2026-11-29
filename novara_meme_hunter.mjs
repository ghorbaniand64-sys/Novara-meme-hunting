import fs from 'node:fs/promises';
import path from 'node:path';

const VERSION = 'NOVARA-MEME-HUNTER-V2.5.0-RESTORED-MARKET-FILTERS-CREATOR-QUALITY';
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const STATE_FILE = path.join(ROOT, process.env.NOVARA_STATE_FILE || 'data/meme_hunter_state.json');
const CFG = {
  telegramToken: process.env.TELEGRAM_TOKEN || '',
  chatId: process.env.NOVARA_CHAT_ID || '',
  rpc: (() => { const raw=(process.env.SOLANA_RPC_URL||'').trim(); if(!raw) return 'https://api.mainnet-beta.solana.com'; try { const u=new URL(raw); if(!['https:','http:'].includes(u.protocol) || !u.hostname) throw new Error('invalid protocol/host'); return u.toString(); } catch { console.warn('[RPC_CONFIG_INVALID] SOLANA_RPC_URL is not a valid HTTP(S) URL; using public Solana mainnet RPC fallback.'); return 'https://api.mainnet-beta.solana.com'; } })(),
  pumpKey: (process.env.PUMPPORTAL_API_KEY || '').trim(),
  listenMs: Math.min(255000, Math.max(10000, Number(process.env.HUNTER_LISTEN_MS || 250000))),
  scanLimit: Math.max(10, Math.min(500, Number(process.env.HUNTER_SCAN_LIMIT || 100))),
  maxProfiles: Math.max(10, Math.min(500, Number(process.env.HUNTER_PROFILE_LIMIT || 100))),
  minDevScore: Math.max(0, Math.min(35, Number(process.env.HUNTER_MIN_DEV_SCORE || 22))),
  minPoolScore: Math.max(35, Math.min(100, Number(process.env.HUNTER_MIN_POOL_SCORE || 48))),
  minEarlyLiquidity: Math.max(0, Number(process.env.HUNTER_MIN_EARLY_LIQUIDITY_USD || 750)),
  min5mVolume: Math.max(0, Number(process.env.HUNTER_MIN_5M_VOLUME_USD || 250)),
  min5mTx: Math.max(4, Math.min(100, Number(process.env.HUNTER_MIN_5M_TX || 8))),
  maxDevChecksPerRun: Math.max(1, Math.min(30, Number(process.env.HUNTER_MAX_DEV_CHECKS_PER_RUN || 15))),
  maxDevChecksPerDay: Math.max(30, Math.min(250, Number(process.env.HUNTER_MAX_DEV_CHECKS_PER_DAY || 200))),
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = v => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null);
const esc = v => String(v ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const short = v => v ? `${String(v).slice(0,6)}…${String(v).slice(-5)}` : '—';
function formatEventTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'نامشخص';
  const fmt = (timeZone) => new Intl.DateTimeFormat('en-GB', {
    timeZone, day:'2-digit', month:'2-digit', year:'numeric',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
  }).format(date);
  return `${fmt('Europe/Berlin')} (Europe/Berlin) | ${fmt('UTC')} UTC`;
}
function formatVirtualSol(value) {
  const n = num(value);
  if (n === null) return 'نامشخص';
  // Pump launch feeds report vSolInBondingCurve in lamports (1 SOL = 1e9 lamports).
  const sol = n / 1e9;
  return `${sol.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:4})} SOL`;
}

async function loadState() {
  try { const s = JSON.parse(await fs.readFile(STATE_FILE, 'utf8')); return { seen: s.seen || {}, events: s.events || {}, stats: s.stats || {}, devCache: s.devCache || {}, devApi: s.devApi || {}, creatorReports:s.creatorReports||{}, creatorAttempts:s.creatorAttempts||{}, lastRun: s.lastRun || null }; }
  catch { return { seen: {}, events: {}, stats: {}, devCache:{}, devApi:{}, creatorReports:{}, creatorAttempts:{}, lastRun: null }; }
}
async function saveState(s) { await fs.mkdir(path.dirname(STATE_FILE), {recursive:true}); await fs.writeFile(STATE_FILE, JSON.stringify(s,null,2)+'\n'); }
async function fetchJson(url, options={}, timeout=12000) {
  const c = new AbortController(); const t = setTimeout(()=>c.abort(),timeout);
  try { const r = await fetch(url,{...options,signal:c.signal,headers:{accept:'application/json',...(options.headers||{})}}); if(!r.ok) throw new Error(`HTTP ${r.status} ${url}`); return await r.json(); }
  finally { clearTimeout(t); }
}
async function telegram(text) {
  if (!CFG.telegramToken || !CFG.chatId) { console.warn('[TELEGRAM_DISABLED] TELEGRAM_TOKEN or NOVARA_CHAT_ID missing'); return false; }
  const j = await fetchJson(`https://api.telegram.org/bot${CFG.telegramToken}/sendMessage`, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:CFG.chatId,text,parse_mode:'HTML',disable_web_page_preview:true})});
  if(!j.ok) throw new Error(j.description || 'Telegram send failed'); return true;
}
function buildBirth(e, dev) {
  return [
    '🟠 <b>NOVARA  |  TOKEN BIRTH WATCH</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `🪙 <b>${esc(e.name)}  ($${esc(e.symbol)})</b>`,
    '',
    '📍 <b>مشخصات توکن</b>',
    `├ شبکه: <b>Solana</b>`,
    `├ Mint: <code>${esc(e.mint)}</code>`,
    `└ سازنده: <code>${esc(e.creator)}</code>`,
    '',
    '⚡ <b>اطلاعات رویداد لانچ</b>',
    `├ زمان دریافت: ${formatEventTime(e.eventAt)}`,
    `├ Virtual SOL: <b>${formatVirtualSol(e.virtualSol)}</b>`,
    `└ Market Cap (SOL): <b>${e.marketCapSol == null ? 'نامشخص' : `${num(e.marketCapSol).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:4})} SOL`}</b>`,
    '',
    '🧠 <b>اعتبار سازنده</b>',
    `├ امتیاز: <b>${dev.score}/35</b>`,
    `├ لانچ‌های قبلی: ${dev.launches}`, 
    `└ نرخ Graduation: ${dev.graduationRate == null ? 'نامشخص' : `${(dev.graduationRate*100).toFixed(1)}%`}`,
    `منبع سابقه: pumpdata.fun (داده تاریخی)`,
    '',
    `📡 منبع رویداد: <b>${esc(e.source)}</b>`,
    e.signature ? `🔗 Signature: <code>${esc(e.signature)}</code>` : '',
    '━━━━━━━━━━━━━━━━━━━━',
    'ℹ️ این پیام فقط تولد توکن را ثبت می‌کند؛ هنوز وجود استخر DEX، قدرت خرید یا امکان فروش تأیید نشده است.',
    '👁️ پایش و اطلاع‌رسانی בלבד | بدون خرید، امضا یا سفارش.'
  ].filter(Boolean).join('\n');
}
function creatorStatusLabel(dev) {
  if(!dev) return 'بررسی سابقه پس از هشدار انجام می‌شود';
  if(dev.verified) return `${dev.score}/35`;
  const labels={INSUFFICIENT_HISTORY_DATA:'داده تاریخی کافی نیست؛ گزارشی ارسال نمی‌شود',INVALID_HISTORY_DATA:'ساختار داده تاریخی معتبر نیست؛ گزارشی ارسال نمی‌شود',NO_VERIFIABLE_HISTORY:'سابقه قابل‌تأیید یافت نشد',CREATOR_MISSING:'آدرس سازنده در داده منبع موجود نیست',API_UNAVAILABLE:'دریافت اطلاعات سابقه ناموفق بود',DAILY_OR_RUN_BUDGET:'بررسی به‌دلیل محدودیت درخواست به تعویق افتاد'};
  return labels[dev.reason] || 'وضعیت سابقه نامشخص';
}
function buildPool(p, eventType='NEW_DEX_POOL', quality={}) {
  const age = p.poolCreatedAt ? `${Math.max(0,(Date.now()-p.poolCreatedAt)/60000).toFixed(1)} دقیقه (Pool indexer)` : 'نامشخص';
  const mintAge = p.mintCreatedAt ? `${Math.max(0,(Date.now()-p.mintCreatedAt)/60000).toFixed(1)} دقیقه (رویداد تولد)` : 'تأییدنشده';
  const money = v => v == null ? 'نامشخص' : `$${Number(v).toLocaleString('en-US',{maximumFractionDigits:0})}`;
  const count = v => v == null ? '—' : Number(v).toLocaleString('en-US');
  const pct = v => v == null ? 'نامشخص' : `${v}%`;
  const title = eventType==='MIGRATION_CONFIRMED' ? '🟣 NOVARA  |  DEX MIGRATION CONFIRMED' : '🟢 NOVARA  |  EARLY MOMENTUM ALERT';
  return [
    `<b>${title}</b>`,
    '━━━━━━━━━━━━━━━━━━━━',
    `🪙 <b>${esc(p.name)}  ($${esc(p.symbol)})</b>`,
    '',
    '📍 <b>مشخصات استخر</b>',
    `├ شبکه: <b>Solana</b>`,
    `├ DEX: <b>${esc(p.dex || 'نامشخص')}</b>`,
    `├ سن واقعی Mint: <b>${mintAge}</b>`,
    `├ سن استخر: <b>${age}</b>`,
    `└ Pool: <code>${esc(p.pool || 'نامشخص')}</code>`,
    '',
    '💧 <b>وضعیت بازار</b>',
    `├ نقدینگی: <b>${money(p.liquidityUsd)}</b>`,
    `├ قیمت بازار: <b>${p.priceUsd==null?'نامشخص':`$${esc(p.priceUsd)}`}</b>`,
    `└ حجم معاملات: <b>۵دقیقه ${money(p.volume5m)}  |  ۲۴ساعت ${money(p.volume24h)}</b>`,
    '',
    '📊 <b>جریان خرید و فروش</b>',
    `├ ۵ دقیقه: 🟢 خرید ${count(p.buys5m)}  |  🔴 فروش ${count(p.sells5m)}`,
    `├ تغییر قیمت ۵دقیقه: <b>${pct(p.priceChange5m)}</b>`,
    `└ ۲۴ ساعت: ${count(p.buys24h)} تراکنش خرید  |  ${count(p.sells24h)} تراکنش فروش`,
    '',
    '🎯 <b>ارزیابی NOVARA</b>',
    `├ امتیاز مومنتوم: <b>${quality.score ?? '—'}/100</b>`,
    `└ سابقه سازنده: <b>${esc(quality.devStatus || (quality.devScore == null ? 'بررسی پس از هشدار انجام می‌شود' : `${quality.devScore}/35`))}</b>`,
    '',
    `📡 منبع داده: <b>${esc(p.source)}</b>`,
    p.url ? `🔎 <a href="${esc(p.url)}">مشاهده استخر در DexScreener</a>` : '',
    '━━━━━━━━━━━━━━━━━━━━',
    'ℹ️ این استخر از فیلتر اولیه عبور کرده است. امتیاز، پیش‌بینی رشد یا تضمین فروش‌پذیری نیست؛ سن استخر نیز طبق گزارش indexer است.',
    '👁️ فقط پایش و اطلاع‌رسانی | بدون خرید، امضا یا سفارش.'
  ].filter(Boolean).join('\n');
}
function scoreDeveloper(data) {
  if(!data || typeof data!=='object') return {verified:false,reason:'INSUFFICIENT_HISTORY_DATA'};
  const r=data.record||data.deployer||data.creator||{};
  const w=data.last_90_days||data.last90Days||data.performance_90d||{};
  const pick=(obj,keys)=>{ for(const k of keys) if(obj[k]!==undefined&&obj[k]!==null&&obj[k]!==''&&Number.isFinite(Number(obj[k]))) return Number(obj[k]); return null; };
  const launches=pick(r,['launches','total_launches','totalLaunches','tokens_launched']);
  const grads=pick(r,['graduations','graduated','total_graduations','totalGraduations']);
  const rawRate=pick(r,['graduation_rate','graduationRate','graduationRatePct']);
  const measured=pick(w,['launches_measured','launchesMeasured','measured_launches','total']);
  const doubled=pick(w,['doubled','tokens_doubled','double_count']);
  const tenX=pick(w,['ten_x','tenX','tokens_10x']);
  const held=pick(w,['held_2x','held2x','held_at_2x']);
  const dead=pick(w,['dead_next_day','deadNextDay','dead']);
  // Missing fields must remain unknown; never convert missing performance data into zero-performance history.
  if(launches===null || launches<1 || (grads===null && rawRate===null) || measured===null || measured<1 || [doubled,tenX,held,dead].every(v=>v===null))
    return {verified:false,reason:'INSUFFICIENT_HISTORY_DATA'};
  const rate=rawRate!==null ? (rawRate>1?rawRate/100:rawRate) : grads/launches;
  if(!Number.isFinite(rate)||rate<0||rate>1.0001) return {verified:false,reason:'INVALID_HISTORY_DATA'};
  const d=doubled??0, x=tenX??0, h=held??0, deadN=dead??0, denom=Math.max(1,measured);
  const performance=Math.min(1,rate/0.35)*15 + Math.min(1,(d+x)/denom/0.35)*8 + Math.min(1,h/denom/0.12)*7;
  const sample=Math.min(1,Math.log1p(measured)/Math.log1p(30))*5;
  const deadPenalty=Math.min(10,(deadN/denom)*12);
  const score=Math.max(0,Math.min(35,Math.round(performance+sample-deadPenalty)));
  return {verified:true,score,launches,graduations:grads,graduationRate:rate,measured,doubled:d,tenX:x,held:h,dead:deadN,asOf:data.as_of||data.data_as_of||null,reason:'HISTORICAL_DEPLOYER_RECORD'};
}
async function getDeveloperRecord(address,state,stats) {
  if(!address) return {verified:false,score:0,reason:'CREATOR_MISSING'};
  const now=Date.now(), cached=state.devCache?.[address];
  if(cached && now-Number(cached.checkedAt||0)<7*24*60*60*1000) return cached.result;
  const day=new Date().toISOString().slice(0,10);
  state.devApi ||= {day,calls:0};
  if(state.devApi.day!==day) state.devApi={day,calls:0};
  if(Number(state.devApi.calls||0)>=CFG.maxDevChecksPerDay || Number(stats.devChecks||0)>=CFG.maxDevChecksPerRun) return {verified:false,score:0,reason:'DAILY_OR_RUN_BUDGET'};
  try {
    state.devApi.calls=Number(state.devApi.calls||0)+1; stats.devChecks=(stats.devChecks||0)+1;
    const data=await fetchJson(`https://pumpdata.fun/free/deployer/${encodeURIComponent(address)}`,{},10000);
    const result=scoreDeveloper(data);
    if(result.verified) { state.devCache ||= {}; state.devCache[address]={checkedAt:now,result}; }
    console.log(`[DEV_REPUTATION] creator=${short(address)} score=${result.verified?`${result.score}/35`:'NOT_REPORTED'} launches=${result.launches??'unknown'} graduationRate=${result.graduationRate??'unknown'} result=${result.reason}`);
    return result;
  } catch(e) {
    console.warn(`[DEV_REPUTATION_UNAVAILABLE] creator=${short(address)} ${e.message}`);
    return {verified:false,score:0,reason:'API_UNAVAILABLE'};
  }
}
function scorePoolQuality(pool,devScore) {
  const liq=Number(pool.liquidityUsd||0), vol=Number(pool.volume24h||0);
  const buys=Number(pool.buys24h||0), sells=Number(pool.sells24h||0), tx=buys+sells;
  const liqScore=liq>=20000?25:liq>=10000?22:liq>=5000?18:liq>=2500?12:0;
  const volScore=vol>=50000?20:vol>=20000?17:vol>=10000?14:vol>=5000?9:0;
  const activityScore=tx>=200&&buys>sells?20:tx>=80&&buys>sells?16:tx>=30&&buys>=sells?11:0;
  const score=Math.min(100,Math.max(0,Math.round(devScore+liqScore+volScore+activityScore)));
  return {score,devScore,liqScore,volScore,activityScore,buys,sells};
}

// Fast-lane score is based on recent (5m) flow, not cumulative 24h totals.
// Developer reputation and security enrichment never block the first market alert.
function scoreEarlyMomentum(pool, previous={}) {
  const liq=num(pool.liquidityUsd), vol5=num(pool.volume5m), buys5=num(pool.buys5m), sells5=num(pool.sells5m);
  const tx5=(buys5??0)+(sells5??0), prev=previous.snapshot||{};
  const deltaVol5=vol5!==null && num(prev.volume5m)!==null ? Math.max(0,vol5-num(prev.volume5m)) : null;
  const deltaTx5=buys5!==null && sells5!==null && num(prev.buys5m)!==null && num(prev.sells5m)!==null
    ? Math.max(0,tx5-(Number(prev.buys5m)+Number(prev.sells5m))) : null;
  const prevLiq=num(prev.liquidityUsd);
  const liqGrowth=liq!==null&&prevLiq!==null&&prevLiq>0?(liq-prevLiq)/prevLiq:null;
  const liqPts=liq===null?0:liq>=10000?25:liq>=5000?22:liq>=2500?18:liq>=1500?14:liq>=CFG.minEarlyLiquidity?10:0;
  const volPts=vol5===null?0:vol5>=5000?20:vol5>=2000?17:vol5>=1000?14:vol5>=500?10:vol5>=CFG.min5mVolume?6:0;
  const activityPts=tx5>=60?20:tx5>=30?17:tx5>=18?13:tx5>=CFG.min5mTx?9:0;
  const buyRatio=buys5!==null&&sells5!==null&&tx5>0?buys5/Math.max(1,sells5):0;
  const flowPts=buyRatio>=2?20:buyRatio>=1.5?16:buyRatio>=1.2?12:buyRatio>1?6:0;
  const growthPts=(deltaTx5!==null&&deltaTx5>=20?8:deltaTx5>=10?6:deltaTx5>=4?3:0)
    +(deltaVol5!==null&&deltaVol5>=1500?7:deltaVol5>=500?5:deltaVol5>=150?2:0)
    +(liqGrowth!==null&&liqGrowth>=0.15?5:liqGrowth!==null&&liqGrowth>=0.05?3:0);
  const ageMin=pool.poolCreatedAt?Math.max(0,(Date.now()-pool.poolCreatedAt)/60000):null;
  const earlyBonus=ageMin!==null&&ageMin<=15?5:ageMin!==null&&ageMin<=45?2:0;
  const buys24=num(pool.buys24h), sells24=num(pool.sells24h), vol24=num(pool.volume24h);
  const dailyPts=(vol24!==null&&vol24>=10000?3:0)+(buys24!==null&&sells24!==null&&buys24>sells24?4:0)+(buys24!==null&&buys24>=30?3:0);
  const score=Math.min(100,liqPts+volPts+activityPts+flowPts+growthPts+earlyBonus+dailyPts);
  const enoughData=liq!==null&&liq>=CFG.minEarlyLiquidity&&vol5!==null&&vol5>=CFG.min5mVolume&&buys5!==null&&sells5!==null&&tx5>=CFG.min5mTx;
  const strongFlow=buyRatio>=1.2 && buys5>=5;
  const accelerated=deltaTx5!==null&&deltaTx5>=4 && deltaVol5!==null&&deltaVol5>=150;
  const sellDominated=buyRatio<0.85 || sells5>buys5*1.35;
  const eligible=enoughData&&!sellDominated&&score>=CFG.minPoolScore&&(strongFlow||accelerated);
  return {score,eligible,liqPts,volPts,activityPts,flowPts,growthPts,earlyBonus,dailyPts,buys:buys5,sells:sells5,tx:tx5,buyRatio,deltaVol:deltaVol5,deltaTx:deltaTx5,liqGrowth,ageMin,enoughData,sellDominated,volume5m:vol5,buys24,sells24,volume24h:vol24};
}

async function collectLaunchEvents() {
  const provider = CFG.pumpKey ? 'PUMPPORTAL' : 'PUMPDEV_FREE';
  const endpoint = CFG.pumpKey ? `wss://pumpportal.fun/api/data?api-key=${encodeURIComponent(CFG.pumpKey)}` : 'wss://pumpdev.io/ws';
  if(typeof WebSocket === 'undefined') return {events:[],status:'WEBSOCKET_UNAVAILABLE',provider};
  return new Promise(resolve => {
    const events=[]; let done=false, ws, timer;
    const finish = status => { if(done)return; done=true; clearTimeout(timer); try{ws?.close();}catch{} resolve({events,status,provider}); };
    try {
      ws = new WebSocket(endpoint);
      timer = setTimeout(()=>finish('LISTEN_WINDOW_COMPLETE'), CFG.listenMs);
      ws.addEventListener('open',()=>{
        ws.send(JSON.stringify({method:'subscribeNewToken'}));
        if(CFG.pumpKey) ws.send(JSON.stringify({method:'subscribeMigration'}));
        console.log(`[LAUNCH_FEED_OPEN] provider=${provider} listen=${CFG.listenMs}ms`);
      });
      ws.addEventListener('message',ev=>{
        try {
          const d=JSON.parse(String(ev.data||''));
          const mint=String(d.mint||d.tokenAddress||d.token_address||'').trim(); if(!mint)return;
          const typ=String(d.txType||d.type||'').toLowerCase();
          const migration=typ.includes('migrat')||Boolean(d.pool||d.poolAddress||d.pool_address);
          events.push({kind:migration?'MIGRATION_EVENT':'TOKEN_BIRTH',mint,name:String(d.name||'Unknown').slice(0,80),symbol:String(d.symbol||'UNKNOWN').slice(0,24),creator:d.traderPublicKey||d.creator||d.user||null,uri:d.uri||null,virtualSol:num(d.vSolInBondingCurve),marketCapSol:num(d.marketCapSol),signature:d.signature||null,source:provider,eventAt:Date.now(),reportedPool:d.pool||d.poolAddress||d.pool_address||null});
        } catch {}
      });
      ws.addEventListener('error',()=>finish('SOCKET_ERROR'));
      ws.addEventListener('close',()=>finish('SOCKET_CLOSED'));
    } catch(e) { finish(`CONNECT_ERROR:${e.message}`); }
  });
}
async function discoverPools() {
  const out=[], errors=[];
  try {
    const j=await fetchJson('https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token,quote_token&page=1',{headers:{accept:'application/json;version=20230302'}});
    const included=new Map((j.included||[]).map(x=>[x.id,x.attributes||{}]));
    for(const row of j.data||[]) {
      const a=row.attributes||{}, rel=row.relationships||{};
      const b=included.get(rel.base_token?.data?.id)||{}, q=included.get(rel.quote_token?.data?.id)||{};
      const quoteSet=new Set(['SOL','WSOL','USDC','USDT','WETH','ETH','WBTC']);
      const baseQuote=quoteSet.has(String(b.symbol||'').toUpperCase()); const target=baseQuote&&q.address?q:b; const quote=target===b?q:b;
      const mint=String(target.address||target.token_address||'').trim(); if(!mint)continue;
      out.push({kind:'DEX_POOL',mint,name:target.name||'Unknown',symbol:target.symbol||'UNKNOWN',pool:a.address||row.id?.split('_').slice(1).join('_')||null,dex:a.dex_id||'GeckoTerminal',poolCreatedAt:a.pool_created_at?Date.parse(a.pool_created_at):null,liquidityUsd:num(a.reserve_in_usd),priceUsd:num(a.base_token_price_usd),volume24h:num(a.volume_usd?.h24),source:'GECKOTERMINAL_NEW_POOLS',url:`https://www.geckoterminal.com/solana/pools/${a.address||''}`});
    }
  } catch(e) { errors.push(`GeckoTerminal: ${e.message}`); }
  try {
    const profiles=await fetchJson('https://api.dexscreener.com/token-profiles/latest/v1');
    for(const p of (Array.isArray(profiles)?profiles:[]).slice(0,CFG.maxProfiles)) if(String(p.chainId||'').toLowerCase()==='solana'&&p.tokenAddress) out.push({kind:'TOKEN_PROFILE',mint:p.tokenAddress,name:String(p.description||'New token profile').slice(0,80),symbol:'UNKNOWN',source:'DEXSCREENER_LATEST_PROFILE',url:p.url||''});
  } catch(e) { errors.push(`DexScreener profiles: ${e.message}`); }
  return {items:out,errors};
}
async function lookupPool(mint) {
  try {
    const pairs=await fetchJson(`https://api.dexscreener.com/token-pairs/v1/solana/${encodeURIComponent(mint)}`);
    const rows=(Array.isArray(pairs)?pairs:[]).filter(p=>String(p.chainId).toLowerCase()==='solana').sort((a,b)=>(num(b.liquidity?.usd)||0)-(num(a.liquidity?.usd)||0));
    const p=rows[0]; if(!p)return null;
    const isBase=String(p.baseToken?.address||'').toLowerCase()===mint.toLowerCase(); const token=isBase?p.baseToken:p.quoteToken;
    return {kind:'DEX_POOL',mint,name:token?.name||'Unknown',symbol:token?.symbol||'UNKNOWN',pool:p.pairAddress||null,dex:p.dexId||'Unknown',poolCreatedAt:num(p.pairCreatedAt),liquidityUsd:num(p.liquidity?.usd),priceUsd:num(p.priceUsd),volume24h:num(p.volume?.h24),buys24h:num(p.txns?.h24?.buys),sells24h:num(p.txns?.h24?.sells),volume5m:num(p.volume?.m5),buys5m:num(p.txns?.m5?.buys),sells5m:num(p.txns?.m5?.sells),volume1h:num(p.volume?.h1),buys1h:num(p.txns?.h1?.buys),sells1h:num(p.txns?.h1?.sells),priceChange5m:num(p.priceChange?.m5),source:'DEXSCREENER_TOKEN_PAIRS',url:p.url||''};
  } catch(e) { console.warn(`[PAIR_LOOKUP_ERROR] mint=${short(mint)} ${e.message}`); return null; }
}
async function sendDeveloperEnrichment(creator,dev,linkedTokens=[]) {
  if(!dev?.verified || !Number.isFinite(dev.score) || !Number.isFinite(dev.launches) || !Number.isFinite(dev.graduationRate)) return false;
  const tokenLines=linkedTokens.slice(0,8).map(t=>`• ${esc(t.name||'Unknown')} ($${esc(t.symbol||'UNKNOWN')}) — <code>${esc(t.mint)}</code>`);
  const body=[
    '🧬 <b>NOVARA | VERIFIED CREATOR HISTORY</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `Creator: <code>${esc(creator)}</code>`,
    `├ امتیاز سابقه: <b>${dev.score}/35</b>`,
    `├ لانچ‌های ثبت‌شده: <b>${dev.launches}</b>`,
    `├ Graduation: <b>${(dev.graduationRate*100).toFixed(1)}%</b>`,
    `├ نمونه بررسی‌شده: <b>${dev.measured}</b>`,
    `└ تاریخ داده: <b>${esc(dev.asOf||'در پاسخ API اعلام نشده')}</b>`,
    '', '<b>توکن‌های مرتبط:</b>', ...(tokenLines.length?tokenLines:['• موردی در دفتر رویداد ثبت نشده']),
    '', 'ℹ️ این گزارش فقط در صورت وجود داده تاریخی کافی ارسال می‌شود؛ داده ناقص یا ناموجود هیچ پیام جداگانه‌ای تولید نمی‌کند.',
    '━━━━━━━━━━━━━━━━━━━━'
  ].join('\n');
  return await telegram(body);
}

async function inspectTokenRisk(mint) {
  const rpcCall = async (method, params) => {
    const data=await fetchJson(CFG.rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})},10000);
    if(data?.error) throw new Error(`RPC ${method}: ${data.error.message||JSON.stringify(data.error)}`);
    return data;
  };
  try {
    const [account,supply,largest]=await Promise.all([
      rpcCall('getAccountInfo',[mint,{encoding:'base64',commitment:'confirmed'}]),
      rpcCall('getTokenSupply',[mint,{commitment:'confirmed'}]),
      rpcCall('getTokenLargestAccounts',[mint,{commitment:'confirmed'}])
    ]);
    if(!account?.result || !supply?.result?.value || !largest?.result?.value) throw new Error('RPC returned incomplete token account/supply/holder data');
    const raw=account?.result?.value?.data?.[0];
    let mintAuthority='نامشخص', freezeAuthority='نامشخص';
    if(raw && typeof raw==='string') {
      const b=Buffer.from(raw,'base64');
      if(b.length>=82) {
        mintAuthority=b.readUInt32LE(0)===0?'غیرفعال/لغوشده':'فعال';
        freezeAuthority=b.readUInt32LE(46)===0?'غیرفعال/لغوشده':'فعال';
      }
    }
    const total=num(supply?.result?.value?.uiAmount);
    const holders=(largest?.result?.value||[]).slice(0,10).map(x=>num(x.uiAmount)).filter(x=>x!==null);
    const top10=total&&total>0?holders.reduce((a,b)=>a+b,0)/total:null;
    const top1=total&&total>0&&holders.length?holders[0]/total:null;
    const flags=[];
    if(mintAuthority==='فعال') flags.push('اختیار ضرب توکن فعال است');
    if(freezeAuthority==='فعال') flags.push('اختیار فریز فعال است');
    if(top1!==null&&top1>=0.20) flags.push('سهم بزرگ‌ترین حساب حداقل ۲۰٪ است');
    if(top10!==null&&top10>=0.60) flags.push('سهم ۱۰ حساب بزرگ حداقل ۶۰٪ است');
    return {ok:true,mintAuthority,freezeAuthority,top1,top10,flags};
  } catch(e) { return {ok:false,error:e.message}; }
}
async function sendRiskEnrichment(mint,name,symbol) {
  const r=await inspectTokenRisk(mint);
  const pct=x=>x===null?'نامشخص':`${(x*100).toFixed(1)}%`;
  const body=[
    '🛡️ <b>NOVARA  |  TOKEN RISK REPORT</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `🪙 <b>${esc(name)}  ($${esc(symbol)})</b>`,
    `Mint: <code>${esc(mint)}</code>`,
    '',
    r.ok ? [
      '🔐 <b>بررسی اختیارات توکن</b>',
      `├ Mint Authority: <b>${r.mintAuthority}</b>`,
      `└ Freeze Authority: <b>${r.freezeAuthority}</b>`,
      '',
      '👥 <b>تمرکز دارندگان</b>',
      `├ بزرگ‌ترین دارنده: <b>${pct(r.top1)}</b>`,
      `└ ۱۰ دارنده بزرگ: <b>${pct(r.top10)}</b>`
    ].join('\n') : `⚠️ بررسی RPC ناموفق بود: ${esc(r.error)}`,
    '',
    r.ok ? (r.flags.length ? `🚨 <b>موارد قابل توجه:</b> ${r.flags.map(esc).join(' | ')}` : '🟢 در داده‌های قابل‌دریافت، پرچم ساده‌ای مشاهده نشد.') : 'نتیجه امنیتی قابل استنتاج نیست؛ بررسی انجام نشد.',
    '━━━━━━━━━━━━━━━━━━━━',
    'ℹ️ این غربال اولیه است و مالکیت/قفل LP، امکان واقعی فروش، مالیات یا همه کیف‌پول‌های مرتبط را تأیید یا رد نمی‌کند.'
  ].join('\n');
  await telegram(body);
  console.log(`[TOKEN_RISK_ENRICHMENT] mint=${short(mint)} ok=${r.ok} flags=${r.flags?.length??'UNKNOWN'}`);
  return r;
}

async function processEvent(e,state,stats) {
  const prior=state.events[e.mint]||{};
  if(e.kind==='TOKEN_BIRTH') {
    state.events[e.mint]={...prior,mint:e.mint,name:e.name,symbol:e.symbol,creator:e.creator,firstEventAt:prior.firstEventAt||e.eventAt,source:e.source,launchEvent:e};
    console.log(`[TOKEN_BIRTH_QUEUED] mint=${short(e.mint)} creator=${short(e.creator)} — entering real-time early-momentum lane`);
  } else if(e.kind==='MIGRATION_EVENT') {
    state.events[e.mint]={...prior,mint:e.mint,name:e.name,symbol:e.symbol,migrationSeenAt:prior.migrationSeenAt||Date.now(),reportedPool:e.reportedPool||null,source:e.source};
    console.log(`[MIGRATION_EVENT] mint=${short(e.mint)} pool=${e.reportedPool||'not-provided'} — awaiting independent DEX pool verification`);
  }
}
async function main() {
  const started=Date.now(),state=await loadState();
  state.seen ||= {}; state.events ||= {}; state.stats ||= {}; state.devCache ||= {}; state.devApi ||= {}; state.creatorReports ||= {}; state.creatorAttempts ||= {};
  const stats={birthAlerts:0,earlyAlerts:0,poolAlerts:0,profilesSeen:0,poolsSeen:0,devChecks:0,devRejected:0,poolRejected:0,deferred:0,errors:0};
  console.log(`${VERSION} START | READ-ONLY / NO ORDERS / NO AUTO-BUY`);
  console.log(`[CONFIG] listen=${CFG.listenMs}ms scanLimit=${CFG.scanLimit} source=${CFG.pumpKey?'PumpPortal':'PumpDev public feed'} fastLane=ON devGate=NON_BLOCKING`);
  const feed=await collectLaunchEvents(); console.log(`[LAUNCH_FEED_END] provider=${feed.provider} status=${feed.status} events=${feed.events.length}`);
  for(const e of feed.events) { try{await processEvent(e,state,stats);}catch(err){stats.errors++;console.error(`[EVENT_ERROR] ${err.message}`);} }
  const discovered=await discoverPools(); stats.errors+=discovered.errors.length;
  const candidates=new Map();
  for(const x of discovered.items) {
    if(x.kind==='DEX_POOL') candidates.set(x.mint,{...candidates.get(x.mint),...x});
    else {stats.profilesSeen++; const prior=candidates.get(x.mint)||{}; candidates.set(x.mint,{...prior,...x});}
  }
  // Every fresh birth is checked for a pair immediately in this run; no creator API wait.
  for(const [mint,ev] of Object.entries(state.events)) {
    const age=Date.now()-Number(ev.firstEventAt||ev.migrationSeenAt||0);
    if(age<2*60*60*1000 && !ev.poolAlertedAt && !candidates.has(mint)) candidates.set(mint,{kind:'PENDING_LAUNCH',mint,name:ev.name||'Unknown',symbol:ev.symbol||'UNKNOWN',source:'LIVE_BIRTH_FAST_LANE'});
  }
  let scanned=0;
  const scanQueue=[...candidates.values()].sort((a,b)=>{
    const rank=x=>x.source==='LIVE_BIRTH_FAST_LANE'?0:x.kind==='DEX_POOL'?1:2;
    const ra=rank(a), rb=rank(b); if(ra!==rb)return ra-rb;
    const aa=a.poolCreatedAt?Math.max(0,Date.now()-a.poolCreatedAt):Number.MAX_SAFE_INTEGER;
    const ab=b.poolCreatedAt?Math.max(0,Date.now()-b.poolCreatedAt):Number.MAX_SAFE_INTEGER;
    return aa-ab;
  });
  for(const item of scanQueue.slice(0,CFG.scanLimit)) {
    scanned++; const prior=state.events[item.mint]||{};
    try {
      const found=await lookupPool(item.mint);
      const pool=found ? {...item,...found,liquidityUsd:found.liquidityUsd??item.liquidityUsd,volume24h:found.volume24h??item.volume24h,buys24h:found.buys24h??item.buys24h,sells24h:found.sells24h??item.sells24h,volume5m:found.volume5m,buys5m:found.buys5m,sells5m:found.sells5m,volume1h:found.volume1h,buys1h:found.buys1h,sells1h:found.sells1h,priceChange5m:found.priceChange5m,poolCreatedAt:found.poolCreatedAt??item.poolCreatedAt} : (item.kind==='DEX_POOL'?item:null);
      if(!pool?.pool) { stats.deferred++; console.log(`[FAST_LANE_PENDING] mint=${short(item.mint)} pool=NOT_YET_INDEXED — will recheck, no developer gate`); continue; }
      stats.poolsSeen++;
      pool.mintCreatedAt=prior.firstEventAt||prior.migrationSeenAt||null;
      const momentum=scoreEarlyMomentum(pool,prior);
      const now=Date.now();
      const next={...prior,mint:item.mint,name:pool.name||item.name,symbol:pool.symbol||item.symbol,pool:pool.pool,poolSource:pool.source,poolCreatedAt:pool.poolCreatedAt||null,snapshot:{at:now,liquidityUsd:pool.liquidityUsd,volume5m:pool.volume5m,buys5m:pool.buys5m,sells5m:pool.sells5m},lastMomentum:{score:momentum.score,at:now}};
      if(!prior.earlyMomentumAlertedAt && momentum.eligible) {
        const quality={score:momentum.score,devScore:prior.devReputation?.verified?prior.devReputation.score:null,devStatus:creatorStatusLabel(prior.devReputation),buys:momentum.buys,sells:momentum.sells};
        const msg=buildPool(pool,'NEW_DEX_POOL',quality).replace('NOVARA — NEW DEX POOL DETECTED','NOVARA — EARLY MOMENTUM DETECTED').replace('سابقه سازنده: ${quality.devScore ?? \'—\'}/35','سابقه سازنده: در حال بررسی / غیرمسدودکننده');
        const sent=await telegram(msg);
        if(sent){next.earlyMomentumAlertedAt=now;stats.earlyAlerts++;stats.poolAlerts++;}
        console.log(`[EARLY_MOMENTUM] mint=${short(item.mint)} score=${momentum.score}/100 eligible=true sent=${sent} liq=${pool.liquidityUsd??'UNKNOWN'} tx=${momentum.tx} buyRatio=${momentum.buyRatio.toFixed(2)} deltaTx5m=${momentum.deltaTx??'BASELINE'} volume5m=${momentum.volume5m??'UNKNOWN'}`);
      } else if(!prior.earlyMomentumAlertedAt) {
        stats.poolRejected++;
        console.log(`[EARLY_FILTERED] mint=${short(item.mint)} score=${momentum.score}/100 threshold=${CFG.minPoolScore} liquidity=${pool.liquidityUsd??'UNKNOWN'} tx=${momentum.tx} buyRatio=${momentum.buyRatio.toFixed(2)} growthTx5m=${momentum.deltaTx??'BASELINE'} volume5m=${momentum.volume5m??'UNKNOWN'} sellDominated=${momentum.sellDominated} reason=${!momentum.enoughData?'INSUFFICIENT_5M_MARKET_DATA':momentum.sellDominated?'SELL_DOMINATED':'MOMENTUM_BELOW_THRESHOLD'}`);
      }
      state.events[item.mint]=next;
    } catch(e) {stats.errors++;console.error(`[FAST_LANE_ERROR] ${short(item.mint)} ${e.message}`);}
    await sleep(80);
  }
  // Token-risk RPC checks are post-alert enrichment: never hold the fast-lane notification.
  let riskChecks=0;
  for(const [mint,ev] of Object.entries(state.events)) {
    if(riskChecks>=4) break;
    const lastRiskAttempt=Number(ev.riskCheckAttemptAt||0);
    if(ev.earlyMomentumAlertedAt && !ev.riskCheckAt && Date.now()-lastRiskAttempt>=30*60*1000) {
      riskChecks++; ev.riskCheckAttemptAt=Date.now();
      try { const result=await sendRiskEnrichment(mint,ev.name||'Unknown',ev.symbol||'UNKNOWN'); if(result?.ok) { ev.riskCheckAt=Date.now(); ev.riskCheckStatus='OK'; } else ev.riskCheckStatus='RPC_UNAVAILABLE_RETRY'; }
      catch(err) { ev.riskCheckStatus='REPORT_DELIVERY_ERROR'; console.warn(`[TOKEN_RISK_ENRICHMENT_ERROR] mint=${short(mint)} ${err.message}`); }
    }
  }
  // Creator history is post-alert enrichment. One verified report per creator wallet, never one per mint.
  let reputationChecked=0;
  const creators=new Map();
  for(const [mint,ev] of Object.entries(state.events)) {
    if(!ev.creator) continue;
    const row=creators.get(ev.creator)||{tokens:[],events:[]};
    row.tokens.push({mint,name:ev.name||'Unknown',symbol:ev.symbol||'UNKNOWN'}); row.events.push(ev); creators.set(ev.creator,row);
  }
  for(const [creator,row] of creators) {
    if(reputationChecked>=CFG.maxDevChecksPerRun) break;
    const cached=state.devCache?.[creator];
    if(cached?.result?.verified) {
      if(!state.creatorReports?.[creator]) {
        const sent=await sendDeveloperEnrichment(creator,cached.result,row.tokens);
        if(sent) state.creatorReports[creator]={sentAt:Date.now(),score:cached.result.score};
      }
      for(const ev of row.events) ev.devReputation=cached.result;
      continue;
    }
    if(state.creatorReports?.[creator]) continue;
    const lastAttempt=Number(state.creatorAttempts?.[creator]||0);
    if(Date.now()-lastAttempt<6*60*60*1000) continue;
    const dev=await getDeveloperRecord(creator,state,stats); reputationChecked++;
    state.creatorAttempts ||= {}; state.creatorAttempts[creator]=Date.now();
    for(const ev of row.events) ev.devReputation=dev;
    if(dev.reason==='DAILY_OR_RUN_BUDGET') { stats.deferred++; continue; }
    if(!dev.verified) {
      console.log(`[DEV_ENRICHMENT_SKIPPED] creator=${short(creator)} reason=${dev.reason} — insufficient/invalid history; no Telegram message`);
      continue;
    }
    try {
      const sent=await sendDeveloperEnrichment(creator,dev,row.tokens);
      if(sent) state.creatorReports[creator]={sentAt:Date.now(),score:dev.score};
      console.log(`[DEV_ENRICHMENT] creator=${short(creator)} score=${dev.score}/35 launches=${dev.launches} sent=${sent}`);
    } catch(err) { console.warn(`[DEV_ENRICHMENT_TELEGRAM_ERROR] creator=${short(creator)} ${err.message}`); }
  }
  state.stats.runs=Number(state.stats.runs||0)+1;
  state.stats.earlyAlerts=Number(state.stats.earlyAlerts||0)+stats.earlyAlerts;
  state.stats.lastRun= new Date().toISOString(); state.lastRun=state.stats.lastRun;
  const cutoff=Date.now()-7*24*60*60*1000;
  for(const [mint,v] of Object.entries(state.events)) if(Number(v.earlyMomentumAlertedAt||v.poolAlertedAt||v.migrationSeenAt||v.firstEventAt||0)<cutoff) delete state.events[mint];
  await saveState(state);
  console.log(`${VERSION} END | feedEvents=${feed.events.length} profiles=${stats.profilesSeen} poolCandidates=${discovered.items.filter(x=>x.kind==='DEX_POOL').length} scanned=${scanned} earlyAlerts=${stats.earlyAlerts} devEnrichmentChecks=${stats.devChecks} riskChecks=${riskChecks} marketFiltered=${stats.poolRejected} deferredRechecks=${stats.deferred} errors=${stats.errors} elapsed=${Math.round((Date.now()-started)/1000)}s`);
  for(const e of discovered.errors) console.log(`[DISCOVERY_WARNING] ${e}`);
}
if(process.env.HUNTER_SELF_TEST==='1') {
  const assert=(await import('node:assert/strict')).default;
  assert.equal(num(null),null); assert.equal(num('12.5'),12.5); assert.equal(num('bad'),null);
  const birth=buildBirth({name:'Test',symbol:'TST',mint:'mint',eventAt:Date.now(),source:'TEST'},{score:25,launches:5,graduationRate:0.4});
  assert.ok(birth.includes('TOKEN BIRTH WATCH'));
  assert.ok(birth.includes('Europe/Berlin'));
  assert.equal(formatVirtualSol(30000000000), '30.00 SOL');
  assert.ok(birth.includes('اعتبار سازنده'));
  const dev=scoreDeveloper({record:{launches:10,graduations:4,graduation_rate:0.4},last_90_days:{launches_measured:10,doubled:4,ten_x:1,held_2x:2,dead_next_day:1}});
  assert.ok(dev.verified && dev.score>0 && dev.score<=35);
  assert.equal(scoreDeveloper({record:{launches:72,graduations:0}}).reason,'INSUFFICIENT_HISTORY_DATA');
  assert.equal(scoreDeveloper({record:{launches:72,graduations:0},last_90_days:{launches_measured:0}}).verified,false);
  assert.equal(scoreDeveloper({record:{launches:72,graduations:0},last_90_days:{launches_measured:20}}).reason,'INSUFFICIENT_HISTORY_DATA');
  const q=scorePoolQuality({liquidityUsd:12000,volume24h:25000,buys24h:150,sells24h:40},25);
  assert.ok(q.score>=70);
  const early=scoreEarlyMomentum({liquidityUsd:3000,volume5m:2500,buys5m:35,sells5m:12,poolCreatedAt:Date.now()},{snapshot:{volume5m:1000,buys5m:10,sells5m:5,liquidityUsd:2500}});
  assert.ok(early.score>0 && early.eligible);
  const unknownDevStillEligible=scoreEarlyMomentum({liquidityUsd:3000,volume5m:2500,buys5m:35,sells5m:12,poolCreatedAt:Date.now()},{snapshot:{volume5m:1000,buys5m:10,sells5m:5,liquidityUsd:2500}});
  assert.equal(unknownDevStillEligible.eligible,true);
  const fake24hOnly=scoreEarlyMomentum({liquidityUsd:20000,volume24h:200000,buys24h:5000,sells24h:100, poolCreatedAt:Date.now()});
  assert.equal(fake24hOnly.eligible,false);
  const sellPressure=scoreEarlyMomentum({liquidityUsd:5000,volume5m:3000,buys5m:10,sells5m:40,poolCreatedAt:Date.now()});
  assert.equal(sellPressure.eligible,false);
  assert.ok(birth.includes('هنوز وجود استخر DEX، قدرت خرید یا امکان فروش تأیید نشده است')); 
  const pool=buildPool({name:'Test',symbol:'TST',mint:'mint',pool:'pool',source:'TEST',dex:'PumpSwap',poolCreatedAt:Date.now()-240000,liquidityUsd:13200,priceUsd:0.00004054,volume5m:32206,volume24h:32206,buys5m:790,sells5m:572,buys24h:790,sells24h:572,priceChange5m:34.21,url:'https://dexscreener.com/solana/test'},'NEW_DEX_POOL',{score:82,devStatus:'بررسی سابقه پس از هشدار انجام می‌شود'});
  assert.ok(pool.includes('EARLY MOMENTUM ALERT'));
  assert.ok(pool.includes('نقدینگی:'));
  assert.ok(pool.includes('قیمت بازار:'));
  assert.ok(pool.includes('حجم معاملات:'));
  assert.ok(pool.includes('۵دقیقه'));
  assert.ok(pool.includes('۲۴ساعت'));
  assert.ok(pool.includes('سن استخر:'));
  assert.ok(pool.includes('تغییر قیمت ۵دقیقه:'));
  assert.ok(pool.includes('34.21%'));
  assert.ok(pool.includes('امتیاز مومنتوم'));
  assert.ok(pool.includes('82/100'));
  assert.ok(pool.includes('سابقه سازنده:'));
  assert.ok(pool.includes('تضمین فروش‌پذیری'));
  assert.equal(creatorStatusLabel({verified:false,reason:'NO_VERIFIABLE_HISTORY'}),'سابقه قابل‌تأیید یافت نشد');
  assert.equal(creatorStatusLabel({verified:false,reason:'API_UNAVAILABLE'}),'دریافت اطلاعات سابقه ناموفق بود');
  assert.ok(buildPool({name:'T',symbol:'T',source:'TEST'},'NEW_DEX_POOL',{score:70,devStatus:'سابقه قابل‌تأیید یافت نشد'}).includes('سابقه قابل‌تأیید یافت نشد')); 
  console.log('SELF_TEST_OK');
} else main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
