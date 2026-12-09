import fs from 'node:fs/promises';
import path from 'node:path';

const VERSION = 'NOVARA-MEME-HUNTER-V3.4.0-AURELIA-PULSE-QUALITY-GATE';
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const STATE_FILE = path.join(ROOT, process.env.NOVARA_STATE_FILE || 'data/meme_hunter_state.json');
const CFG = {
  telegramToken: process.env.TELEGRAM_TOKEN || '',
  chatId: process.env.NOVARA_CHAT_ID || '',
  rpc: (() => {
    const raw=(process.env.SOLANA_RPC_URL||'').trim();
    if(!raw) { console.warn('[RPC_CONFIG_MISSING] SOLANA_RPC_URL is empty; using public Solana RPC fallback (rate-limited).'); return 'https://api.mainnet-beta.solana.com'; }
    try {
      const u=new URL(raw);
      if(!['https:','http:'].includes(u.protocol) || !u.hostname || /\\s/.test(raw)) throw new Error('invalid protocol/host/whitespace');
      return u.toString();
    } catch {
      console.warn('[RPC_CONFIG_INVALID] SOLANA_RPC_URL must be a complete https:// or http:// endpoint; using public Solana RPC fallback (rate-limited).');
      return 'https://api.mainnet-beta.solana.com';
    }
  })(),
  rpcHistoryMaxPages: Math.max(1,Math.min(30,Number(process.env.HUNTER_RPC_HISTORY_MAX_PAGES||12))),
  rpcRetryCount: Math.max(0,Math.min(5,Number(process.env.HUNTER_RPC_RETRIES||3))),
  pumpKey: (process.env.PUMPPORTAL_API_KEY || '').trim(),
  aureliaKey: (process.env.AURELIA_API_KEY || '').trim(),
  aureliaPulseLimit: Math.max(10, Math.min(100, Number(process.env.AURELIA_PULSE_LIMIT || 100))),
  aureliaMaxAgeSeconds: Math.max(60, Math.min(3600, Number(process.env.AURELIA_PULSE_MAX_AGE_SECONDS || 600))),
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
  maxPoolAgeMinutes: Math.max(1, Math.min(15, Number(process.env.HUNTER_MAX_POOL_AGE_MINUTES || 15))),
  maxMintAgeChecksPerRun: Math.max(1, Math.min(100, Number(process.env.HUNTER_MAX_MINT_AGE_CHECKS_PER_RUN || 35))),
  maxTradeFlowChecksPerRun: Math.max(1, Math.min(30, Number(process.env.HUNTER_MAX_TRADE_FLOW_CHECKS_PER_RUN || 12))),
  prelaunchWatchMinutes: Math.max(15, Math.min(90, Number(process.env.HUNTER_PRELAUNCH_WATCH_MINUTES || 60))),
  minCreatorOpportunityScore: Math.max(0, Math.min(35, Number(process.env.HUNTER_MIN_CREATOR_OPPORTUNITY_SCORE || 22))),
  maxPrelaunchAlertsPerRun: Math.max(1, Math.min(20, Number(process.env.HUNTER_MAX_PRELAUNCH_ALERTS_PER_RUN || 8))),
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = v => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null);
const esc = v => String(v ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const short = v => v ? `${String(v).slice(0,6)}…${String(v).slice(-5)}` : '—';
function formatEventTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'نامشخص';
  const dateText = new Intl.DateTimeFormat('fa-IR-u-ca-persian-nu-latn', {
    timeZone:'Asia/Tehran', year:'numeric', month:'2-digit', day:'2-digit'
  }).format(date);
  const timeText = new Intl.DateTimeFormat('fa-IR-u-nu-latn', {
    timeZone:'Asia/Tehran', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
  }).format(date);
  return `${dateText} | ${timeText} (به وقت ایران)`;
}
function eventTimestamp(value) {
  if(value===undefined||value===null||value==='') return Date.now();
  const n=Number(value);
  if(Number.isFinite(n)) return n<1e12?n*1000:n;
  const parsed=Date.parse(String(value));
  return Number.isFinite(parsed)?parsed:Date.now();
}
function launchStageLabel(e={}) {
  if(e.dexPoolVerified || e.poolVerified) return 'DEX POOL VERIFIED';
  if(e.migrationReported || e.complete===true || e.isMigrated===true) return 'MIGRATION REPORTED — DEX POOL VERIFICATION PENDING';
  if(num(e.virtualSol)!==null || num(e.marketCapSol)!==null) return 'BONDING CURVE / LAUNCH ACTIVITY OBSERVED';
  return 'TOKEN BIRTH OBSERVED — NO POOL VERIFIED';
}
function formatVirtualSol(value) {
  const n = num(value);
  if (n === null) return 'نامشخص';
  // PumpPortal reports vSolInBondingCurve in SOL units (not lamports).
  return `${n.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:4})} SOL`;
}
function creatorProfile(state, address) {
  if (!address) return {tokenCount:0, firstSeenAt:null, lastSeenAt:null, repeat:false, names:[]};
  const records = Object.values(state.events || {}).filter(x => x && x.creator === address);
  const names = [...new Set(records.map(x => `${x.name || 'Unknown'} ($${x.symbol || 'UNKNOWN'})`))].slice(0,4);
  const times = records.map(x => Number(x.firstEventAt || x.birthAlertedAt || 0)).filter(Number.isFinite).filter(x=>x>0);
  return {tokenCount:records.length, firstSeenAt:times.length?Math.min(...times):null, lastSeenAt:times.length?Math.max(...times):null, repeat:records.length>1, names};
}

async function loadState() {
  try { const s = JSON.parse(await fs.readFile(STATE_FILE, 'utf8')); return { seen: s.seen || {}, events: s.events || {}, stats: s.stats || {}, devCache: s.devCache || {}, devApi: s.devApi || {}, mintBirths:s.mintBirths||{}, creatorReports:s.creatorReports||{}, creatorAttempts:s.creatorAttempts||{}, prelaunch:s.prelaunch||{}, lastRun: s.lastRun || null }; }
  catch { return { seen: {}, events: {}, stats: {}, devCache:{}, devApi:{}, mintBirths:{}, creatorReports:{}, creatorAttempts:{}, prelaunch:{}, lastRun: null }; }
}
async function saveState(s) { await fs.mkdir(path.dirname(STATE_FILE), {recursive:true}); await fs.writeFile(STATE_FILE, JSON.stringify(s,null,2)+'\n'); }
async function fetchJson(url, options={}, timeout=12000) {
  let lastError;
  for(let attempt=0;attempt<=CFG.rpcRetryCount;attempt++) {
    const c=new AbortController(), t=setTimeout(()=>c.abort(),timeout);
    try {
      const r=await fetch(url,{...options,signal:c.signal,headers:{accept:'application/json',...(options.headers||{})}});
      if(!r.ok) {
        const retryable=r.status===429||r.status===408||r.status>=500;
        const error=new Error(`HTTP ${r.status} ${url}`);
        if(!retryable||attempt>=CFG.rpcRetryCount) throw error;
        const retryAfter=Number(r.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter)&&retryAfter>0?Math.min(15000,retryAfter*1000):Math.min(12000,900*(2**attempt)));
        lastError=error; continue;
      }
      return await r.json();
    } catch(e) {
      lastError=e;
      const retryable=e.name==='AbortError'||/fetch failed|network|socket|ECONNRESET|ETIMEDOUT/i.test(e.message||'');
      if(!retryable||attempt>=CFG.rpcRetryCount) throw e;
      await sleep(Math.min(10000,700*(2**attempt)));
    } finally { clearTimeout(t); }
  }
  throw lastError||new Error('HTTP_REQUEST_FAILED');
}
async function getVerifiedMintBirth(mint, state) {
  const cached=state.mintBirths?.[mint];
  if(cached?.createdAt && cached.source==='SOLANA_MINT_SIGNATURE_HISTORY') return cached;
  const limit=1000; let before=null, oldest=null, page=0, total=0;
  // getSignaturesForAddress is newest-first. Walk backwards with `before` until
  // the RPC returns a short page; a full first page is NOT proof of truncation.
  while(page<CFG.rpcHistoryMaxPages) {
    const config={limit,commitment:'finalized'};
    if(before) config.before=before;
    const data=await fetchJson(CFG.rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getSignaturesForAddress',params:[mint,config]})},15000);
    if(data?.error) throw new Error(`RPC getSignaturesForAddress: ${data.error.message||JSON.stringify(data.error)}`);
    const signatures=data?.result;
    if(!Array.isArray(signatures)||signatures.length===0) {
      if(!oldest) throw new Error('MINT_SIGNATURE_HISTORY_EMPTY');
      break;
    }
    total+=signatures.length;
    oldest=signatures[signatures.length-1];
    page++;
    if(signatures.length<limit) break;
    before=oldest.signature;
    if(!before) throw new Error('MINT_SIGNATURE_HISTORY_CURSOR_MISSING');
  }
  if(!oldest?.blockTime || !Number.isFinite(Number(oldest.blockTime))) throw new Error('MINT_CREATION_BLOCKTIME_UNAVAILABLE');
  // If every allowed page was full, the oldest observed signature may not be
  // the mint's first-ever signature. Do not label it a verified birth time.
  if(page>=CFG.rpcHistoryMaxPages && total>=limit*CFG.rpcHistoryMaxPages)
    throw new Error('MINT_SIGNATURE_HISTORY_LIMIT_REACHED');
  const result={createdAt:Number(oldest.blockTime)*1000,signature:oldest.signature||null,verifiedAt:Date.now(),source:'SOLANA_MINT_SIGNATURE_HISTORY',historyPages:page,historySignatures:total};
  state.mintBirths ||= {}; state.mintBirths[mint]=result;
  return result;
}
function ageDecision(createdAt, maxMinutes, now=Date.now()) {
  if(!Number.isFinite(Number(createdAt)) || Number(createdAt)<=0) return 'UNVERIFIED';
  const age=now-Number(createdAt);
  if(age<0) return 'FUTURE_TIMESTAMP';
  return age < maxMinutes*60000 ? 'FRESH' : 'TOO_OLD';
}
async function telegram(text, returnMeta=false) {
  if (!CFG.telegramToken || !CFG.chatId) { console.warn('[TELEGRAM_DISABLED] TELEGRAM_TOKEN or NOVARA_CHAT_ID missing'); return false; }
  const j = await fetchJson(`https://api.telegram.org/bot${CFG.telegramToken}/sendMessage`, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:CFG.chatId,text,parse_mode:'HTML',disable_web_page_preview:true})});
  if(!j.ok) throw new Error(j.description || 'Telegram send failed'); return returnMeta ? j.result : true;
}
async function editTelegramMessage(messageId, text) {
  if(!messageId || !CFG.telegramToken || !CFG.chatId) return false;
  const j=await fetchJson(`https://api.telegram.org/bot${CFG.telegramToken}/editMessageText`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:CFG.chatId,message_id:messageId,text,parse_mode:'HTML',disable_web_page_preview:true})});
  if(!j.ok && !String(j.description||'').includes('message is not modified')) throw new Error(j.description||'Telegram edit failed');
  return true;
}
function buildPrelaunch(e, dev, ageMinutes) {
  const verified=Boolean(dev?.verified);
  const quality=verified ? `${dev.score}/35 | ${dev.launches} لانچ | Graduation ${dev.graduationRate==null?'نامشخص':`${(dev.graduationRate*100).toFixed(1)}%`} | نمونه ${dev.measured}` : 'سابقه سازنده هنوز قابل‌تأیید نیست';
  return [
    '🧬 <b>NOVARA  |  PRE-LAUNCH CREATOR OPPORTUNITY</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `🪙 <b>${esc(e.name)}  ($${esc(e.symbol)})</b>`,
    '',
    '📍 <b>وضعیت پیش از تشکیل استخر</b>',
    `├ شبکه: <b>Solana</b>`,
    `├ Mint: <code>${esc(e.mint)}</code>`,
    `├ سازنده: <code>${esc(e.creator)}</code>`,
    `├ سن Mint: <b>${ageMinutes.toFixed(1)} دقیقه</b>`,
    `├ مرحله لانچ: <b>${esc(launchStageLabel(e))}</b>`,
    `└ وضعیت DEX: <b>هنوز استخر تأیید نشده</b>`,
    '',
    '🧠 <b>هوش سازنده</b>',
    `├ اعتبار تاریخی: <b>${esc(quality)}</b>`,
    `└ منبع: <b>PumpData historical deployer record</b>`,
    '',
    '⚡ <b>اطلاعات لانچ‌پد</b>',
    `├ Virtual SOL: <b>${formatVirtualSol(e.virtualSol)}</b>`,
    `└ Market Cap (SOL): <b>${e.marketCapSol==null?'نامشخص':`${Number(e.marketCapSol).toFixed(3)} SOL`}</b>`,
    `├ وضعیت منحنی عرضه: <b>${esc(e.complete===true?'تکمیل طبق فید؛ انتظار تأیید استخر': 'در حال پایش؛ تکمیل تأیید نشده')}</b>`,
    '',
    '📡 <b>منبع کشف:</b> '+esc(e.source),
    e.signature?`🔗 Signature: <code>${esc(e.signature)}</code>`:'',
    '━━━━━━━━━━━━━━━━━━━━',
    'ℹ️ این هشدار فرصتِ پایش پیش از تشکیل استخر است؛ زمان عرضه یا مهاجرت به DEX قابل پیش‌بینی قطعی نیست. NOVARA این Mint را تا حداکثر ۶۰ دقیقه پایش می‌کند و فقط با مشاهده استخر واقعی، مرحله بعد را ارزیابی می‌کند.',
    '👁️ فقط پایش و اطلاع‌رسانی | بدون خرید، امضا یا سفارش.'
  ].filter(Boolean).join('\n');
}

function buildBirth(e, dev=null, profile=null, market=null) {
  const verified=Boolean(dev?.verified);
  const creatorStatus=verified
    ? `${dev.score}/35 | ${dev.launches} لانچ | Graduation ${dev.graduationRate==null?'نامشخص':`${(dev.graduationRate*100).toFixed(1)}%`}`
    : (dev?.reason==='CREATOR_MISSING' || !e.creator ? 'آدرس سازنده در رویداد موجود نیست' : 'بررسی سابقه پس از ارسال هشدار در حال انجام است');
  const p=profile || {tokenCount:0,repeat:false,names:[]};
  const creatorActivity = !e.creator ? 'اطلاعات سازنده در دسترس نیست' :
    `${p.tokenCount||1} توکن مشاهده‌شده در سوابق NOVARA${p.repeat?' | سازنده پرتکرار':''}`;
  return [
    '🟠 <b>NOVARA  |  INSTANT TOKEN BIRTH</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `🪙 <b>${esc(e.name)}  ($${esc(e.symbol)})</b>`,
    '',
    '📍 <b>مشخصات توکن</b>',
    `├ شبکه: <b>Solana</b>`,
    `├ Mint: <code>${esc(e.mint)}</code>`,
    `└ سازنده: <code>${esc(e.creator)}</code>`,
    '',
    '⚡ <b>رویداد ایجاد توکن</b>',
    `├ زمان دریافت: <b>${formatEventTime(e.eventAt)}</b>`,
    `├ مرحله: <b>${esc(launchStageLabel(e))}</b>`,
    `├ Virtual SOL: <b>${formatVirtualSol(e.virtualSol)}</b>`,
    `└ Market Cap: <b>${e.marketCapSol == null ? 'نامشخص' : `${num(e.marketCapSol).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:4})} SOL`}</b>`,
    '',
    '🧠 <b>پروفایل سازنده</b>',
    `├ فعالیت در NOVARA: <b>${esc(creatorActivity)}</b>`,
    `└ سابقه تاریخی: <b>${esc(creatorStatus)}</b>`,
    p.repeat && p.names?.length ? `توکن‌های مشاهده‌شده: ${esc(p.names.join('، '))}` : '',
    'منبع سابقه تاریخی: PumpData (در صورت دسترسی)',
    '',
    `📡 منبع رویداد: <b>${esc(e.source)}</b>`,
    e.signature ? `🔗 تراکنش: <code>${esc(e.signature)}</code>` : '',
    '',
    '🚀 <b>لینک‌های بررسی و ورود</b>',
    `├ <a href="https://pump.fun/coin/${encodeURIComponent(e.mint)}">صفحه لانچ در Pump.fun</a>`,
    `└ <a href="https://jup.ag/swap/SOL-${encodeURIComponent(e.mint)}">باز کردن Swap در Jupiter</a> (در صورت وجود مسیر معامله)`,
    ...(market?.pool ? [
      '',
      '💧 <b>بازار تأییدشده</b>',
      `├ DEX: <b>${esc(market.dex || 'نامشخص')}</b>`,
      `└ <a href="${esc(market.url || `https://dexscreener.com/solana/${market.pool}`)}">مشاهده استخر و بازار</a>`
    ] : [
      '',
      '💧 <b>DEX: هنوز استخر تأیید نشده است</b>'
    ]),
    '━━━━━━━━━━━━━━━━━━━━',
    '⚠️ دریافت رویداد ایجاد به معنی وجود استخر DEX، نقدشوندگی یا امکان فروش نیست. لینک Jupiter فقط در صورت ایجاد مسیر معاملاتی قابل استفاده است.',
    '👁️ پایش و اطلاع‌رسانی | بدون خرید، امضا یا سفارش.'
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
    ...(p.tradeFlow15m ? [
      `└ نمونه معاملات ۱۵دقیقه‌ای: 🟢 ${count(p.tradeFlow15m.uniqueBuyers)} خریدار مستقل | 🔴 ${count(p.tradeFlow15m.uniqueSellers)} فروشنده مستقل`,
      `   خرید $${Number(p.tradeFlow15m.buyVolumeUsd||0).toLocaleString('en-US',{maximumFractionDigits:0})} | فروش $${Number(p.tradeFlow15m.sellVolumeUsd||0).toLocaleString('en-US',{maximumFractionDigits:0})} | خالص ${p.tradeFlow15m.netFlowUsd>=0?'+':''}$${Number(p.tradeFlow15m.netFlowUsd||0).toLocaleString('en-US',{maximumFractionDigits:0})}`
    ] : []),
    '',
    '🎯 <b>ارزیابی NOVARA</b>',
    `├ امتیاز مومنتوم: <b>${quality.score ?? '—'}/100</b>`,
    `└ سابقه سازنده: <b>${esc(quality.devStatus || (quality.devScore == null ? 'بررسی پس از هشدار انجام می‌شود' : `${quality.devScore}/35`))}</b>`,
    '',
    `📡 منبع داده: <b>${esc(p.source)}</b>`,
    p.url ? `🔎 <a href="${esc(p.url)}">مشاهده استخر در DexScreener</a>` : '',
    `🛒 <a href="https://jup.ag/swap/SOL-${encodeURIComponent(p.mint)}">باز کردن Swap در Jupiter</a> (در صورت وجود مسیر معامله)`,
    `🚀 <a href="https://pump.fun/coin/${encodeURIComponent(p.mint)}">صفحه توکن در Pump.fun</a>`,
    '━━━━━━━━━━━━━━━━━━━━',
    'ℹ️ این استخر از فیلتر اولیه عبور کرده است. امتیاز، پیش‌بینی رشد یا تضمین فروش‌پذیری نیست؛ سن استخر نیز طبق گزارش indexer است.',
    '👁️ فقط پایش و اطلاع‌رسانی | بدون خرید، امضا یا سفارش.'
  ].filter(Boolean).join('\n');
}

function withCreatorStatus(message, dev) {
  const status=dev?.verified ? `${dev.score}/35 | ${dev.launches} لانچ | Graduation ${(dev.graduationRate*100).toFixed(1)}% | نمونه ${dev.measured}`
    : dev?.reason==='API_UNAVAILABLE' ? 'اطلاعات سابقه فعلاً از منبع دریافت نشد'
    : dev?.reason==='DAILY_OR_RUN_BUDGET' ? 'بررسی سابقه به نوبت بعد موکول شد'
    : 'اطلاعات تاریخی کافی برای ارزیابی موجود نیست';
  return message.replace(/└ سابقه سازنده: <b>[^<]*(?:<[^>]+>[^<]*)*<\/b>/, `└ سابقه سازنده: <b>${esc(status)}</b>`);
}

function scoreDeveloper(data) {
  if(!data || typeof data!=='object') return {verified:false,reason:'INSUFFICIENT_HISTORY_DATA'};
  const r=data.record||data.deployer||data.creator||{};
  const w=data.last_90_days||data.last90Days||data.performance_90d||{};
  const pick=(obj,keys)=>{ for(const k of keys) if(obj[k]!==undefined&&obj[k]!==null&&obj[k]!==''&&Number.isFinite(Number(obj[k]))) return Number(obj[k]); return null; };
  const launches=pick(r,['launches','total_launches','totalLaunches','tokens_launched']);
  const grads=pick(r,['graduations','graduated','total_graduations','totalGraduations']);
  const rawRatePct=pick(r,['graduationRatePct']);
  const rawRate=pick(r,['graduation_rate','graduationRate']);
  const measured=pick(w,['launches_measured','launchesMeasured','measured_launches','total']);
  const doubled=pick(w,['doubled','tokens_doubled','double_count']);
  const tenX=pick(w,['ten_x','tenX','tokens_10x']);
  const held=pick(w,['held_2x','held2x','held_at_2x']);
  const dead=pick(w,['dead_next_day','deadNextDay','dead']);
  // Missing fields must remain unknown; never convert missing performance data into zero-performance history.
  if(launches===null || launches<1 || (grads===null && rawRate===null && rawRatePct===null) || measured===null || measured<1 || [doubled,tenX,held,dead].every(v=>v===null))
    return {verified:false,reason:'INSUFFICIENT_HISTORY_DATA'};
  const rate=rawRatePct!==null ? rawRatePct/100 : rawRate!==null ? (rawRate>1?rawRate/100:rawRate) : grads/launches;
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
  const attempted=state.creatorAttempts?.[address];
  if(attempted && now-Number(attempted.checkedAt||0)<6*60*60*1000) return attempted.result;
  const day=new Date().toISOString().slice(0,10);
  state.devApi ||= {day,calls:0};
  if(state.devApi.day!==day) state.devApi={day,calls:0};
  if(Number(state.devApi.calls||0)>=CFG.maxDevChecksPerDay || Number(stats.devChecks||0)>=CFG.maxDevChecksPerRun) return {verified:false,score:0,reason:'DAILY_OR_RUN_BUDGET'};
  try {
    state.devApi.calls=Number(state.devApi.calls||0)+1; stats.devChecks=(stats.devChecks||0)+1;
    const data=await fetchJson(`https://pumpdata.fun/free/deployer/${encodeURIComponent(address)}`,{},10000);
    const result=scoreDeveloper(data);
    if(result.verified) { state.devCache ||= {}; state.devCache[address]={checkedAt:now,result}; }
    else { state.creatorAttempts ||= {}; state.creatorAttempts[address]={checkedAt:now,result}; }
    console.log(`[DEV_REPUTATION] creator=${short(address)} score=${result.verified?`${result.score}/35`:'NOT_REPORTED'} launches=${result.launches??'unknown'} graduationRate=${result.graduationRate??'unknown'} result=${result.reason}`);
    return result;
  } catch(e) {
    console.warn(`[DEV_REPUTATION_UNAVAILABLE] creator=${short(address)} ${e.message}`);
    const result={verified:false,score:0,reason:'API_UNAVAILABLE'};
    state.creatorAttempts ||= {}; state.creatorAttempts[address]={checkedAt:now,result};
    return result;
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
  // Optional 15m wallet-level trade sample. Missing provider data is UNKNOWN, not zero.
  const sampled=pool.tradeFlow15m||null;
  const uniqueBuyers=num(sampled?.uniqueBuyers), uniqueSellers=num(sampled?.uniqueSellers), netFlowRatio=num(sampled?.netFlowRatio);
  const breadthPts=uniqueBuyers===null?0:uniqueBuyers>=50?8:uniqueBuyers>=25?6:uniqueBuyers>=10?4:uniqueBuyers>=5?2:0;
  const netFlowPts=netFlowRatio===null?0:netFlowRatio>=0.20?6:netFlowRatio>=0.05?3:netFlowRatio<=-0.20?-8:netFlowRatio<=-0.05?-4:0;
  const score=Math.min(100,Math.max(0,liqPts+volPts+activityPts+flowPts+growthPts+earlyBonus+dailyPts+breadthPts+netFlowPts));
  const enoughData=liq!==null&&liq>=CFG.minEarlyLiquidity&&vol5!==null&&vol5>=CFG.min5mVolume&&buys5!==null&&sells5!==null&&tx5>=CFG.min5mTx;
  const strongFlow=buyRatio>=1.2 && buys5>=5;
  const accelerated=deltaTx5!==null&&deltaTx5>=4 && deltaVol5!==null&&deltaVol5>=150;
  const sampledSellPressure=netFlowRatio!==null&&num(sampled?.trades)>=5&&netFlowRatio<=-0.25;
  const sellDominated=buyRatio<0.85 || sells5>buys5*1.35 || sampledSellPressure;
  const eligible=enoughData&&!sellDominated&&score>=CFG.minPoolScore&&(strongFlow||accelerated);
  return {score,eligible,liqPts,volPts,activityPts,flowPts,growthPts,earlyBonus,dailyPts,breadthPts,netFlowPts,uniqueBuyers,uniqueSellers,netFlowRatio,buys:buys5,sells:sells5,tx:tx5,buyRatio,deltaVol:deltaVol5,deltaTx:deltaTx5,liqGrowth,ageMin,enoughData,sellDominated,volume5m:vol5,buys24,sells24,volume24h:vol24};
}

// Best-effort 15m trade sample: unique wallet breadth + sampled USD net flow.
// This is supplemental; failures never block the Fast Lane or fabricate zero counts.
async function samplePoolTrades(poolAddress) {
  if(!poolAddress) return null;
  try {
    const j=await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades?page=1`,{},1500);
    const rows=Array.isArray(j?.data)?j.data:[];
    const cutoff=Date.now()-15*60*1000;
    const recent=rows.map(x=>x?.attributes||{}).filter(a=>{
      const raw=a.block_timestamp||a.timestamp;
      const ts=typeof raw==='number'?(raw<1e12?raw*1000:raw):Date.parse(raw||'');
      return Number.isFinite(ts)&&ts>=cutoff&&ts<=Date.now();
    });
    if(!recent.length) return null;
    const buyers=new Set(), sellers=new Set(); let buyUsd=0,sellUsd=0,buyTrades=0,sellTrades=0;
    for(const a of recent){
      const kind=String(a.kind||a.type||'').toLowerCase();
      const wallet=String(a.tx_from_address||a.from_address||'').trim();
      const usd=num(a.volume_in_usd??a.volume_usd??a.amount_usd)||0;
      if(kind==='buy'){buyTrades++;buyUsd+=usd;if(wallet)buyers.add(wallet);}
      else if(kind==='sell'){sellTrades++;sellUsd+=usd;if(wallet)sellers.add(wallet);}
    }
    const total=buyUsd+sellUsd, net=buyUsd-sellUsd, trades=buyTrades+sellTrades;
    if(!trades) return null;
    return {uniqueBuyers:buyers.size,uniqueSellers:sellers.size,buyTrades,sellTrades,trades,buyVolumeUsd:buyUsd,sellVolumeUsd:sellUsd,netFlowUsd:net,netFlowRatio:total>0?net/total:null,sampledAt:Date.now(),source:'GECKOTERMINAL_TRADES_15M'};
  } catch(e){ console.warn(`[TRADE_FLOW_UNAVAILABLE] pool=${short(poolAddress)} ${e.message}`); return null; }
}

function isMigrationFeedEvent(data={}) {
  const type=String(data.txType||data.type||'').toLowerCase();
  // PumpPortal may include a generic `pool: 'pump'` field on CREATE events.
  // A pool/program label is not proof of migration; classify only explicit migration signals.
  return type==='migrate' || type.includes('migration') || data.complete===true || data.isMigrated===true;
}
async function collectLaunchEvents(onEvent=null) {
  const provider = CFG.pumpKey ? 'PUMPPORTAL' : 'PUMPDEV_FREE';
  const endpoint = CFG.pumpKey ? `wss://pumpportal.fun/api/data?api-key=${encodeURIComponent(CFG.pumpKey)}` : 'wss://pumpdev.io/ws';
  if(typeof WebSocket === 'undefined') return {events:[],status:'WEBSOCKET_UNAVAILABLE',provider};
  return new Promise(resolve => {
    const events=[]; let done=false, ws, timer; let eventChain=Promise.resolve();
    const finish = status => { if(done)return; done=true; clearTimeout(timer); try{ws?.close();}catch{} resolve({events,status,provider}); };
    try {
      ws = new WebSocket(endpoint);
      timer = setTimeout(()=>finish('LISTEN_WINDOW_COMPLETE'), CFG.listenMs);
      ws.addEventListener('open',()=>{
        ws.send(JSON.stringify({method:'subscribeNewToken'}));
        if(CFG.pumpKey) ws.send(JSON.stringify({method:'subscribeMigration'}));
        console.log(`[LAUNCH_FEED_OPEN] provider=${provider} listen=${CFG.listenMs}ms`);
      });
      ws.addEventListener('message',async ev=>{
        try {
          const d=JSON.parse(String(ev.data||''));
          const mint=String(d.mint||d.tokenAddress||d.token_address||'').trim(); if(!mint)return;
          const migration=isMigrationFeedEvent(d);
          const event={kind:migration?'MIGRATION_EVENT':'TOKEN_BIRTH',mint,name:String(d.name||'Unknown').slice(0,80),symbol:String(d.symbol||'UNKNOWN').slice(0,24),creator:d.traderPublicKey||d.creator||d.user||null,uri:d.uri||null,virtualSol:num(d.vSolInBondingCurve??d.virtualSol??d.virtual_sol),marketCapSol:num(d.marketCapSol??d.market_cap_sol),complete:d.complete===true,isMigrated:d.isMigrated===true,signature:d.signature||null,source:provider,eventAt:eventTimestamp(d.timestamp??d.createdAt),reportedPool:d.poolAddress||d.pool_address||(migration?d.pool:null)||null};
          events.push(event);
          // Process as soon as the websocket frame arrives. Do not buffer for the end
          // of the 250-second listening window before sending the birth notification.
          if(onEvent) { eventChain=eventChain.then(()=>onEvent(event)).catch(err=>{ console.error('[EVENT_PROCESS_CHAIN_ERROR] '+err.message); }); await eventChain; }
        } catch(e) { console.warn('[LAUNCH_FEED_MESSAGE_ERROR] '+e.message); }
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
  // Boost feeds are discovery inputs only. A paid boost is NOT treated as trust, quality or buy pressure.
  for (const [label,url] of [['LATEST_BOOSTS','https://api.dexscreener.com/token-boosts/latest/v1'],['TOP_BOOSTS','https://api.dexscreener.com/token-boosts/top/v1']]) {
    try {
      const rows=await fetchJson(url);
      for(const row of (Array.isArray(rows)?rows:[]).slice(0,CFG.maxProfiles)) {
        if(String(row.chainId||'').toLowerCase()!=='solana'||!row.tokenAddress) continue;
        out.push({kind:'TOKEN_PROFILE',mint:row.tokenAddress,name:'DexScreener discovered token',symbol:'UNKNOWN',source:`DEXSCREENER_${label}`,url:row.url||''});
      }
    } catch(e) { errors.push(`DexScreener ${label}: ${e.message}`); }
  }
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

async function fetchAureliaPulse(state) {
  if (!CFG.aureliaKey) { console.log('[AURELIA_DISABLED] AURELIA_API_KEY not configured'); return []; }
  const url = new URL('https://app.aurelia.build/api/chains/solana/pulse');
  url.searchParams.set('view','new');
  url.searchParams.set('age',`..${CFG.aureliaMaxAgeSeconds}`);
  url.searchParams.set('limit',String(CFG.aureliaPulseLimit));
  try {
    const payload = await fetchJson(url.toString(), {headers:{Authorization:`Bearer ${CFG.aureliaKey}`}}, 15000);
    const rows = Array.isArray(payload) ? payload : (payload.items || payload.tokens || payload.data || payload.results || payload.rows || []);
    const out=[];
    for (const row of rows) {
      const mint=row.address || row.tokenAddress || row.mint || row.token?.address || row.token?.mint;
      if (!mint || typeof mint !== 'string' || state.events?.[mint]?.firstEventAt) continue;
      const created=row.createdAt || row.created_at || row.launchTime || row.timestamp || row.created || null;
      const eventAt=created ? eventTimestamp(created) : Date.now();
      const ageMs=Date.now()-eventAt;
      if (ageMs < -60000 || ageMs > CFG.aureliaMaxAgeSeconds*1000) continue;
      const token=row.token || row;
      out.push({kind:'TOKEN_BIRTH',mint,name:String(token.name || row.name || 'Unknown').slice(0,80),symbol:String(token.symbol || row.symbol || 'UNKNOWN').slice(0,24),creator:row.creator || row.creatorAddress || row.deployer || row.owner || null,uri:row.uri || token.uri || null,virtualSol:num(row.virtualSol),marketCapSol:num(row.marketCapSol),complete:false,isMigrated:false,signature:row.signature || null,source:'AURELIA_PULSE_LAUNCHPAD_EVENT',eventAt,launchpad:row.launchpad || row.launchpadId || null});
    }
    console.log(`[AURELIA_PULSE_OK] rows=${rows.length} fresh=${out.length} maxAge=${CFG.aureliaMaxAgeSeconds}s`);
    return out;
  } catch(e) { console.error(`[AURELIA_PULSE_ERROR] ${e.message}`); return []; }
}

async function processEvent(e,state,stats) {
  const prior=state.events[e.mint]||{};
  if(e.kind==='TOKEN_BIRTH') {
    state.events[e.mint]={...prior,mint:e.mint,name:e.name,symbol:e.symbol,creator:e.creator||prior.creator||null,firstEventAt:prior.firstEventAt||e.eventAt,source:e.source,launchEvent:e};
    state.prelaunch ||= {};
    state.prelaunch[e.mint]={...(state.prelaunch[e.mint]||{}),mint:e.mint,creator:e.creator||prior.creator||null,firstSeenAt:state.prelaunch[e.mint]?.firstSeenAt||e.eventAt,lastEventAt:e.eventAt,name:e.name,symbol:e.symbol,source:e.source,uri:e.uri||prior.uri||null,virtualSol:e.virtualSol??prior.virtualSol??null,marketCapSol:e.marketCapSol??prior.marketCapSol??null,complete:e.complete===true||prior.complete===true,migrationReported:false,signature:e.signature||prior.signature||null};
    console.log(`[TOKEN_BIRTH_QUEUED] mint=${short(e.mint)} creator=${short(e.creator)} — prelaunch watch ${CFG.prelaunchWatchMinutes}m`);
    // Quality gate: never broadcast every raw birth. Historical creator scoring
    // runs asynchronously so the websocket listener can keep receiving new mints.
    // Only verified creators meeting the configured score receive an instant birth alert.
    const current=state.events[e.mint];
    if(!current.birthAlertedAt && e.creator) {
      stats.birthTasks ||= [];
      stats.birthCreators ||= new Set();
      if(!stats.birthCreators.has(e.creator)) {
        stats.birthCreators.add(e.creator);
        const task=(async()=>{
          try {
            const dev=await getDeveloperRecord(e.creator,state,stats);
            const liveEvent=state.events[e.mint]||current;
            liveEvent.devReputation=dev;
            const watch=state.prelaunch[e.mint];
            if(watch) {
              watch.lastCreatorCheckAt=Date.now();
              watch.creatorStatus=dev.reason||'VERIFIED';
              watch.creatorScore=dev.verified?dev.score:null;
              watch.creatorEnrichedAt=Date.now();
            }
            if(dev.verified && dev.score>=CFG.minCreatorOpportunityScore) {
              const sent=await telegram(buildBirth(e,dev,creatorProfile(state,e.creator)),true);
              if(sent) {
                liveEvent.birthAlertedAt=Date.now();
                liveEvent.birthTelegramMessageId=sent.message_id;
                stats.birthAlerts=(stats.birthAlerts||0)+1;
                console.log(`[TOKEN_BIRTH_ALERT_SENT] mint=${short(e.mint)} creatorScore=${dev.score}/35 messageId=${sent.message_id}`);
              }
            } else {
              liveEvent.birthFilteredAt=Date.now();
              console.log(`[BIRTH_QUALITY_FILTERED] mint=${short(e.mint)} creator=${short(e.creator)} score=${dev.verified?dev.score:'UNKNOWN'} threshold=${CFG.minCreatorOpportunityScore}/35 reason=${dev.reason||'LOW_CREATOR_SCORE'} — retained for market-momentum watch`);
            }
          } catch(err) {
            stats.errors=(stats.errors||0)+1;
            console.error(`[TOKEN_BIRTH_EVALUATION_ERROR] mint=${short(e.mint)} ${err.message}`);
          }
        })();
        stats.birthTasks.push(task);
      } else {
        current.birthFilteredAt=Date.now();
        console.log(`[BIRTH_DUPLICATE_CREATOR_QUEUED] mint=${short(e.mint)} — creator already evaluated this run; retained for market-momentum watch`);
      }
    } else if(!e.creator) {
      current.birthFilteredAt=Date.now();
      console.log(`[BIRTH_QUALITY_FILTERED] mint=${short(e.mint)} reason=CREATOR_MISSING — retained for market-momentum watch`);
    }
  } else if(e.kind==='MIGRATION_EVENT') {
    state.events[e.mint]={...prior,mint:e.mint,name:e.name,symbol:e.symbol,creator:e.creator||prior.creator||null,migrationSeenAt:prior.migrationSeenAt||e.eventAt||Date.now(),reportedPool:e.reportedPool||null,source:e.source,launchEvent:{...(prior.launchEvent||{}),...e},migrationReported:true};
    state.prelaunch ||= {};
    state.prelaunch[e.mint]={...(state.prelaunch[e.mint]||{}),mint:e.mint,creator:e.creator||prior.creator||null,firstSeenAt:state.prelaunch[e.mint]?.firstSeenAt||prior.firstEventAt||e.eventAt||Date.now(),lastEventAt:e.eventAt||Date.now(),name:e.name||prior.name||'Unknown',symbol:e.symbol||prior.symbol||'UNKNOWN',source:e.source,virtualSol:e.virtualSol??prior.launchEvent?.virtualSol??null,marketCapSol:e.marketCapSol??prior.launchEvent?.marketCapSol??null,complete:e.complete===true||e.isMigrated===true,migrationReported:true,reportedPool:e.reportedPool||null,signature:e.signature||null};
    console.log(`[MIGRATION_EVENT] mint=${short(e.mint)} pool=${e.reportedPool||'not-provided'} — awaiting independent DEX pool verification`);
  }
}
async function main() {
  const started=Date.now(),state=await loadState();
  state.seen ||= {}; state.events ||= {}; state.stats ||= {}; state.devCache ||= {}; state.devApi ||= {}; state.mintBirths ||= {}; state.creatorReports ||= {}; state.creatorAttempts ||= {}; state.prelaunch ||= {};
  const stats={birthAlerts:0,prelaunchAlerts:0,earlyAlerts:0,poolAlerts:0,profilesSeen:0,poolsSeen:0,devChecks:0,mintAgeChecks:0,tradeFlowChecks:0,mintRejected:0,poolAgeRejected:0,devRejected:0,poolRejected:0,deferred:0,errors:0,birthTasks:[],birthCreators:new Set()};
  console.log(`${VERSION} START | READ-ONLY / NO ORDERS / NO AUTO-BUY`);
  console.log(`[CONFIG] MODE=PRELAUNCH_FIRST listen=${CFG.listenMs}ms scanLimit=${CFG.scanLimit} source=${CFG.pumpKey?'PumpPortal':'PumpDev public feed'} priority=TOKEN_BIRTH→CREATOR_HISTORY→MIGRATION→DEX_POOL mintAgeMax=${CFG.prelaunchWatchMinutes}m poolAgeMax=${CFG.maxPoolAgeMinutes}m prelaunchWatch=${CFG.prelaunchWatchMinutes}m creatorMin=${CFG.minCreatorOpportunityScore}/35`);
  console.log(`[RPC] endpointHost=${new URL(CFG.rpc).host} historyMaxPages=${CFG.rpcHistoryMaxPages} retries=${CFG.rpcRetryCount}${CFG.rpc.includes('mainnet-beta.solana.com')?' WARNING=PUBLIC_RPC_RATE_LIMITED':''}`);
  console.log(`[AURELIA] enabled=${Boolean(CFG.aureliaKey)} pulseLimit=${CFG.aureliaPulseLimit} maxAge=${CFG.aureliaMaxAgeSeconds}s`);
  const aureliaEvents=await fetchAureliaPulse(state);
  for (const e of aureliaEvents) { try { await processEvent(e,state,stats); await saveState(state); } catch(err) { stats.errors++; console.error(`[AURELIA_EVENT_ERROR] ${err.message}`); } }
  const feed=await collectLaunchEvents(async e=>{ try { await processEvent(e,state,stats); await saveState(state); } catch(err) { stats.errors++; console.error(`[EVENT_ERROR] ${err.message}`); } });
  console.log(`[LAUNCH_FEED_END] provider=${feed.provider} status=${feed.status} events=${feed.events.length}`);
  // Let fast creator checks finish; their result determines whether a birth alert is sent.
  if(stats.birthTasks.length) await Promise.allSettled(stats.birthTasks);
  // Creator history for any still-unresolved watch entries is enrichment only.
  // If a birth message exists, edit that same message when historical data becomes available.
  let prelaunchSent=0;
  const prelaunchQueue=Object.entries(state.prelaunch).sort((a,b)=>
    Number(b[1].migrationReported)-Number(a[1].migrationReported) ||
    Number(b[1].lastEventAt||0)-Number(a[1].lastEventAt||0)
  );
  for(const [mint,watch] of prelaunchQueue) {
    const age=(Date.now()-Number(watch.firstSeenAt||0))/60000;
    const event=state.events[mint]||{};
    if(age<0 || age>CFG.prelaunchWatchMinutes || watch.creatorEnrichedAt || !watch.creator) continue;
    if(prelaunchSent>=CFG.maxPrelaunchAlertsPerRun) break;
    try {
      const dev=await getDeveloperRecord(watch.creator,state,stats);
      watch.lastCreatorCheckAt=Date.now(); watch.creatorStatus=dev.reason||'VERIFIED';
      watch.creatorScore=dev.verified?dev.score:null;
      watch.creatorEnrichedAt=Date.now();
      event.devReputation=dev;
      if(event.birthTelegramMessageId) {
        const updated=buildBirth(event.launchEvent||{...watch,mint,eventAt:watch.firstSeenAt},dev,creatorProfile(state,watch.creator));
        try {
          await editTelegramMessage(event.birthTelegramMessageId,updated);
          console.log(`[BIRTH_CREATOR_ENRICHED] mint=${short(mint)} status=${dev.verified?`${dev.score}/35`:dev.reason}`);
        } catch(err) { console.warn(`[BIRTH_CREATOR_EDIT_ERROR] mint=${short(mint)} ${err.message}`); }
      }
      prelaunchSent++;
    } catch(err) { console.warn(`[PRELAUNCH_CREATOR_CHECK] mint=${short(mint)} ${err.message}`); }
  }
  const discovered=await discoverPools(); stats.errors+=discovered.errors.length;
  const candidates=new Map();
  for(const x of discovered.items) {
    if(x.kind==='DEX_POOL') candidates.set(x.mint,{...candidates.get(x.mint),...x});
    else {stats.profilesSeen++; const prior=candidates.get(x.mint)||{}; candidates.set(x.mint,{...prior,...x});}
  }
  // Every fresh birth is checked for a pair immediately in this run; no creator API wait.
  for(const [mint,ev] of Object.entries(state.events)) {
    const age=Date.now()-Number(ev.firstEventAt||0);
    if(ev.firstEventAt && age<CFG.prelaunchWatchMinutes*60000 && !ev.poolAlertedAt && !ev.earlyMomentumAlertedAt && !candidates.has(mint)) candidates.set(mint,{kind:'PENDING_LAUNCH',mint,name:ev.name||'Unknown',symbol:ev.symbol||'UNKNOWN',source:'LIVE_BIRTH_FAST_LANE'});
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
      if(!state.mintBirths[item.mint] && stats.mintAgeChecks>=CFG.maxMintAgeChecksPerRun) { stats.deferred++; console.log(`[MINT_AGE_DEFERRED] mint=${short(item.mint)} reason=RUN_CHECK_BUDGET`); continue; }
      let mintBirth=state.mintBirths[item.mint]||null;
      if(!mintBirth) { stats.mintAgeChecks++; mintBirth=await getVerifiedMintBirth(item.mint,state); }
      const mintDecision=ageDecision(mintBirth.createdAt,CFG.prelaunchWatchMinutes);
      if(mintDecision==='UNVERIFIED') { stats.deferred++; console.log(`[MINT_AGE_DEFERRED] mint=${short(item.mint)} reason=AGE_NOT_VERIFIED_RETRY_NEXT_RUN`); continue; }
      if(mintDecision!=='FRESH') { stats.mintRejected++; console.log(`[REJECT_MINT_AGE] mint=${short(item.mint)} decision=${mintDecision} max=${CFG.prelaunchWatchMinutes}m`); continue; }
      const found=await lookupPool(item.mint);
      const pool=found ? {...item,...found,liquidityUsd:found.liquidityUsd??item.liquidityUsd,volume24h:found.volume24h??item.volume24h,buys24h:found.buys24h??item.buys24h,sells24h:found.sells24h??item.sells24h,volume5m:found.volume5m,buys5m:found.buys5m,sells5m:found.sells5m,volume1h:found.volume1h,buys1h:found.buys1h,sells1h:found.sells1h,priceChange5m:found.priceChange5m,poolCreatedAt:found.poolCreatedAt??item.poolCreatedAt} : (item.kind==='DEX_POOL'?item:null);
      if(!pool?.pool) { stats.deferred++; console.log(`[FAST_LANE_PENDING] mint=${short(item.mint)} mintAge=FRESH pool=NOT_YET_INDEXED — recheck while prelaunch watch < ${CFG.prelaunchWatchMinutes}m`); continue; }
      const poolDecision=ageDecision(pool.poolCreatedAt,CFG.maxPoolAgeMinutes);
      if(poolDecision!=='FRESH') { stats.poolAgeRejected++; console.log(`[REJECT_POOL_AGE] mint=${short(item.mint)} decision=${poolDecision} max=${CFG.maxPoolAgeMinutes}m`); continue; }
      stats.poolsSeen++;
      pool.mintCreatedAt=mintBirth.createdAt;
      let tradeFlow=prior.tradeFlow15m||null;
      const flowFresh=tradeFlow?.sampledAt && Date.now()-tradeFlow.sampledAt<60000;
      if(!flowFresh && stats.tradeFlowChecks<CFG.maxTradeFlowChecksPerRun){
        stats.tradeFlowChecks++;
        tradeFlow=await samplePoolTrades(pool.pool);
      }
      if(tradeFlow) pool.tradeFlow15m=tradeFlow;
      const momentum=scoreEarlyMomentum(pool,prior);
      const now=Date.now();
      const next={...prior,mint:item.mint,name:pool.name||item.name,symbol:pool.symbol||item.symbol,pool:pool.pool,poolSource:pool.source,poolCreatedAt:pool.poolCreatedAt||null,snapshot:{at:now,liquidityUsd:pool.liquidityUsd,volume5m:pool.volume5m,buys5m:pool.buys5m,sells5m:pool.sells5m},tradeFlow15m:tradeFlow||prior.tradeFlow15m||null,lastMomentum:{score:momentum.score,at:now}};
      if(!prior.earlyMomentumAlertedAt && momentum.eligible) {
        const quality={score:momentum.score,devScore:prior.devReputation?.verified?prior.devReputation.score:null,devStatus:creatorStatusLabel(prior.devReputation),buys:momentum.buys,sells:momentum.sells};
        const msg=buildPool(pool,'NEW_DEX_POOL',quality).replace('NOVARA — NEW DEX POOL DETECTED','NOVARA — EARLY MOMENTUM DETECTED');
        let sent=false;
        if(prior.birthTelegramMessageId) {
          const birthEvent=prior.launchEvent||{mint:item.mint,name:pool.name,symbol:pool.symbol,eventAt:prior.firstEventAt,source:pool.source};
          const combined=buildBirth(birthEvent,prior.devReputation||null,creatorProfile(state,prior.creator),pool);
          try {
            await editTelegramMessage(prior.birthTelegramMessageId,combined);
            sent=true;
            console.log(`[BIRTH_ALERT_UPGRADED_WITH_MARKET] mint=${short(item.mint)} dex=${pool.dex||'UNKNOWN'}`);
          } catch(err) {
            console.warn(`[BIRTH_ALERT_MARKET_EDIT_ERROR] mint=${short(item.mint)} ${err.message}; sending one market fallback`);
            await telegram(msg);
            sent=true;
          }
        } else {
          await telegram(msg);
          sent=true;
        }
        if(sent){
          next.earlyMomentumAlertedAt=now;stats.earlyAlerts++;stats.poolAlerts++;
          const creator=prior.creator||prior.launchEvent?.creator||null;
          if(creator && !prior.devReputation) {
            try {
              const dev=await getDeveloperRecord(creator,state,stats);
              next.devReputation=dev;
            } catch(err) { console.warn(`[CREATOR_INLINE_ERROR] ${short(creator)} ${err.message}`); }
          }
        }
        console.log(`[EARLY_MOMENTUM] mint=${short(item.mint)} score=${momentum.score}/100 eligible=true sent=${sent} liq=${pool.liquidityUsd??'UNKNOWN'} tx=${momentum.tx} buyRatio=${momentum.buyRatio.toFixed(2)} deltaTx5m=${momentum.deltaTx??'BASELINE'} volume5m=${momentum.volume5m??'UNKNOWN'}`);
      } else if(!prior.earlyMomentumAlertedAt) {
        if(!momentum.enoughData && !momentum.sellDominated) {
          stats.deferred++;
          console.log(`[EARLY_RECHECK_QUEUED] mint=${short(item.mint)} score=${momentum.score}/100 reason=INSUFFICIENT_5M_MARKET_DATA — snapshot retained for next run`);
        } else {
          stats.poolRejected++;
          console.log(`[EARLY_FILTERED] mint=${short(item.mint)} score=${momentum.score}/100 threshold=${CFG.minPoolScore} liquidity=${pool.liquidityUsd??'UNKNOWN'} tx=${momentum.tx} buyRatio=${momentum.buyRatio.toFixed(2)} growthTx5m=${momentum.deltaTx??'BASELINE'} volume5m=${momentum.volume5m??'UNKNOWN'} sellDominated=${momentum.sellDominated} reason=${momentum.sellDominated?'SELL_DOMINATED':'MOMENTUM_BELOW_THRESHOLD'}`);
        }
      }
      state.events[item.mint]=next;
    } catch(e) {stats.errors++;console.error(`[FAST_LANE_ERROR] ${short(item.mint)} ${e.message}`);}
    await sleep(80);
  }
  // ALERTS-ONLY MODE: no TOKEN RISK REPORT. Creator history, when available, is
  // inserted into the already-sent EARLY MOMENTUM message by editing that message.
  state.stats.runs=Number(state.stats.runs||0)+1;
  state.stats.earlyAlerts=Number(state.stats.earlyAlerts||0)+stats.earlyAlerts;
  state.stats.lastRun= new Date().toISOString(); state.lastRun=state.stats.lastRun;
  const cutoff=Date.now()-7*24*60*60*1000;
  for(const [mint,v] of Object.entries(state.prelaunch)) if(Number(v.firstSeenAt||0)<Date.now()-CFG.prelaunchWatchMinutes*60000) delete state.prelaunch[mint];
  for(const [mint,v] of Object.entries(state.events)) if(Number(v.earlyMomentumAlertedAt||v.poolAlertedAt||v.migrationSeenAt||v.firstEventAt||0)<cutoff) delete state.events[mint];
  await saveState(state);
  console.log(`${VERSION} END | aureliaLaunchEvents=${aureliaEvents.length} feedEvents=${feed.events.length} birthAlerts=${stats.birthAlerts} prelaunchQueue=${Object.keys(state.prelaunch).length} prelaunchAlerts=${stats.prelaunchAlerts} profiles=${stats.profilesSeen} poolCandidates=${discovered.items.filter(x=>x.kind==='DEX_POOL').length} scanned=${scanned} earlyAlerts=${stats.earlyAlerts} devEnrichmentChecks=${stats.devChecks} mintAgeRejected=${stats.mintRejected} poolAgeRejected=${stats.poolAgeRejected} mintAgeChecks=${stats.mintAgeChecks} marketFiltered=${stats.poolRejected} deferredRechecks=${stats.deferred} errors=${stats.errors} elapsed=${Math.round((Date.now()-started)/1000)}s`);
  for(const e of discovered.errors) console.log(`[DISCOVERY_WARNING] ${e}`);
}
if(process.env.HUNTER_SELF_TEST==='1') {
  const assert=(await import('node:assert/strict')).default;
  assert.equal(num(null),null); assert.equal(num('12.5'),12.5); assert.equal(num('bad'),null);
  assert.equal(ageDecision(Date.now()-14*60000,15),'FRESH');
  assert.equal(ageDecision(Date.now()-15*60000,15),'TOO_OLD');
  assert.equal(ageDecision(null,15),'UNVERIFIED');
  assert.equal(isMigrationFeedEvent({txType:'create',pool:'pump'}),false);
  assert.equal(isMigrationFeedEvent({txType:'migrate',pool:'pump'}),true);
  const birth=buildBirth({name:'Test',symbol:'TST',mint:'mint',eventAt:Date.now(),source:'TEST'},{score:25,launches:5,graduationRate:0.4});
  assert.ok(birth.includes('INSTANT TOKEN BIRTH'));
  assert.ok(birth.includes('pump.fun/coin/mint'));
  assert.ok(birth.includes('jup.ag/swap/SOL-mint'));
  const birthWithDex=buildBirth({name:'Test',symbol:'TST',mint:'mint',eventAt:Date.now(),source:'TEST'}, {verified:true,score:25,launches:5,graduationRate:0.4}, null, {pool:'pool',dex:'PumpSwap',url:'https://dexscreener.com/solana/pool'});
  assert.ok(birthWithDex.includes('PumpSwap') && birthWithDex.includes('dexscreener.com/solana/pool'));
  assert.ok(birth.includes('به وقت ایران'));
  assert.ok(birth.includes('۱۴۰۵') || birth.includes('1405') || birth.includes('۲۰۲۶') || birth.includes('2026')); 
  assert.equal(formatVirtualSol(30), '30.00 SOL');
  assert.equal(formatVirtualSol(null), 'نامشخص');
  assert.equal(formatVirtualSol(0), '0.00 SOL');
  const profileState={events:{a:{creator:'same',name:'A',symbol:'A',firstEventAt:1000},b:{creator:'same',name:'B',symbol:'B',firstEventAt:2000},c:{creator:'other',name:'C',symbol:'C',firstEventAt:3000}}};
  const repeated=creatorProfile(profileState,'same');
  assert.equal(repeated.tokenCount,2); assert.equal(repeated.repeat,true);
  assert.ok(formatEventTime(Date.parse('2026-12-02T21:21:42Z')).includes('به وقت ایران'));

  assert.ok(birth.includes('پروفایل سازنده'));
  assert.ok(buildBirth({name:'Test',symbol:'TST',mint:'mint',eventAt:Date.now(),source:'TEST'},null).includes('آدرس سازنده در رویداد موجود نیست'));
  const pre=buildPrelaunch({name:'Test',symbol:'TST',mint:'mint',creator:'creator',source:'TEST',virtualSol:30000000000,marketCapSol:10},{verified:true,score:28,launches:20,graduationRate:0.4,measured:15},3.5);
  assert.ok(pre.includes('PRE-LAUNCH CREATOR OPPORTUNITY') && pre.includes('هنوز استخر تأیید نشده') && pre.includes('۳.۵')===false);
  assert.equal(launchStageLabel({virtualSol:30000000000}), 'BONDING CURVE / LAUNCH ACTIVITY OBSERVED');
  assert.equal(launchStageLabel({migrationReported:true}), 'MIGRATION REPORTED — DEX POOL VERIFICATION PENDING');
  assert.equal(launchStageLabel({poolVerified:true}), 'DEX POOL VERIFIED');
  assert.ok(Math.abs(eventTimestamp('2026-12-01T10:00:00Z')-Date.parse('2026-12-01T10:00:00Z'))<1);
  assert.equal(eventTimestamp(1700000000),1700000000000);
  const dev=scoreDeveloper({record:{launches:10,graduations:4,graduation_rate:0.4},last_90_days:{launches_measured:10,doubled:4,ten_x:1,held_2x:2,dead_next_day:1}});
  assert.ok(dev.verified && dev.score>0 && dev.score<=35);
  const pctDev=scoreDeveloper({record:{launches:100,graduations:1,graduationRatePct:0.7},last_90_days:{launches_measured:31,doubled:0,ten_x:0,held_2x:0,dead_next_day:20}});
  assert.ok(pctDev.verified); assert.ok(Math.abs(pctDev.graduationRate-0.007)<1e-9);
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
  const walletBreadth=scoreEarlyMomentum({liquidityUsd:5000,volume5m:3000,buys5m:35,sells5m:12,poolCreatedAt:Date.now(),tradeFlow15m:{uniqueBuyers:96,uniqueSellers:70,trades:180,netFlowUsd:600,netFlowRatio:600/7000}});
  assert.equal(walletBreadth.breadthPts,8); assert.equal(walletBreadth.netFlowPts,3);
  const noWalletData=scoreEarlyMomentum({liquidityUsd:5000,volume5m:3000,buys5m:35,sells5m:12,poolCreatedAt:Date.now()});
  assert.equal(noWalletData.uniqueBuyers,null);
  assert.ok(birth.includes('به معنی وجود استخر DEX، نقدشوندگی یا امکان فروش نیست')); 
  const pool=buildPool({name:'Test',symbol:'TST',mint:'mint',pool:'pool',source:'TEST',dex:'PumpSwap',poolCreatedAt:Date.now()-240000,liquidityUsd:13200,priceUsd:0.00004054,volume5m:32206,volume24h:32206,buys5m:790,sells5m:572,buys24h:790,sells24h:572,priceChange5m:34.21,url:'https://dexscreener.com/solana/test'},'NEW_DEX_POOL',{score:82,devStatus:'بررسی سابقه پس از هشدار انجام می‌شود'});
  assert.ok(pool.includes('EARLY MOMENTUM ALERT'));
  assert.ok(pool.includes('نقدینگی:'));
  assert.ok(pool.includes('قیمت بازار:'));
  assert.ok(pool.includes('حجم معاملات:'));
  assert.ok(pool.includes('۵دقیقه'));
  assert.ok(pool.includes('۲۴ساعت'));
  assert.ok(pool.includes('سن استخر:'));
  assert.ok(pool.includes('تغییر قیمت ۵دقیقه:'));
  const walletAlert=buildPool({name:'Test',symbol:'TST',source:'TEST',tradeFlow15m:{uniqueBuyers:96,uniqueSellers:70,trades:180,buyVolumeUsd:3800,sellVolumeUsd:3200,netFlowUsd:600}},'NEW_DEX_POOL',{score:80});
  assert.ok(walletAlert.includes('خریدار مستقل') && walletAlert.includes('فروشنده مستقل') && walletAlert.includes('جریان'));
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
