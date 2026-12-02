import fs from 'node:fs/promises';
import path from 'node:path';

const BASE = (process.env.TONCENTER_API_BASE || 'https://toncenter.com/api/v3').replace(/\/$/, '');
const API_KEY = (process.env.TONCENTER_API_KEY || '').trim();
const TOKEN = process.env.TELEGRAM_TOKEN || '';
const CHAT = process.env.NOVARA_CHAT_ID || '';
const STATE_FILE = path.resolve(process.env.TON_HUNTER_STATE_FILE || 'data/ton_jetton_state.json');
const LIMIT = Math.max(50, Math.min(256, Number(process.env.TON_HUNTER_SCAN_LIMIT || 256)));
const MAX_ALERTS = Math.max(1, Math.min(30, Number(process.env.TON_HUNTER_MAX_ALERTS_PER_RUN || 20)));
const FRESH_MINUTES = Math.max(5, Math.min(1440, Number(process.env.TON_HUNTER_MAX_AGE_MINUTES || 1440)));
const esc = v => String(v ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const short = v => v ? String(v).slice(0,7)+'…'+String(v).slice(-5) : '—';
const asNum = v => v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);

async function getJson(url, timeout=12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const headers = { accept: 'application/json' };
    if (API_KEY) headers['X-API-Key'] = API_KEY;
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + url);
    return await response.json();
  } finally { clearTimeout(timer); }
}
async function sendTelegram(text) {
  if (!TOKEN || !CHAT) throw new Error('TELEGRAM_TOKEN or NOVARA_CHAT_ID missing');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch('https://api.telegram.org/bot' + TOKEN + '/sendMessage', {
      method:'POST', headers:{'content-type':'application/json'}, signal:controller.signal,
      body:JSON.stringify({chat_id:CHAT,text,parse_mode:'HTML',disable_web_page_preview:true})
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.description || 'Telegram send failed');
    return true;
  } finally { clearTimeout(timer); }
}
async function loadState() {
  try {
    const s = JSON.parse(await fs.readFile(STATE_FILE,'utf8'));
    return { initialized: s.initialized === true, seen: s.seen || {}, lastScanAt: s.lastScanAt || null };
  } catch { return { initialized:false, seen:{}, lastScanAt:null }; }
}
async function saveState(s) {
  await fs.mkdir(path.dirname(STATE_FILE),{recursive:true});
  await fs.writeFile(STATE_FILE,JSON.stringify(s,null,2)+'\n');
}
function extractMasters(payload) {
  const rows = payload?.jetton_masters || payload?.masters || payload?.data || [];
  const metadata = payload?.metadata || {};
  return rows.map(row => {
    const address = row.address || row.jetton_master || row.master_address;
    const meta = metadata[address]?.token_info?.[0] || metadata[address] || row.metadata || {};
    return {
      address, name:meta.name || row.name || 'نامشخص', symbol:meta.symbol || row.symbol || 'UNKNOWN',
      admin:row.admin_address || row.adminAddress || null, supply:row.total_supply || row.totalSupply || null,
      mintable:row.mintable, lastLt:row.last_transaction_lt || row.lastTransactionLt || null,
      codeHash:row.code_hash || row.codeHash || null
    };
  }).filter(x => typeof x.address === 'string' && x.address.length > 20);
}
async function getCreationTime(address) {
  // The first indexed transaction is used as an on-chain deployment-time proxy.
  const url = BASE + '/transactions?account=' + encodeURIComponent(address) + '&limit=1&sort=asc';
  const data = await getJson(url, 10000);
  const rows = data?.transactions || data?.data || [];
  if (!rows.length) return null;
  const seconds = asNum(rows[0].utime ?? rows[0].now ?? rows[0].timestamp);
  return seconds && seconds > 0 ? seconds * 1000 : null;
}
async function getDexInfo(address) {
  try {
    const data = await getJson('https://api.dexscreener.com/token-pairs/v1/ton/' + encodeURIComponent(address), 9000);
    const rows = (Array.isArray(data) ? data : []).filter(x => String(x.chainId || '').toLowerCase() === 'ton');
    rows.sort((a,b) => (asNum(b.liquidity?.usd)||0) - (asNum(a.liquidity?.usd)||0));
    const p = rows[0];
    if (!p) return null;
    return { dex:p.dexId || 'Unknown', pool:p.pairAddress || null, url:p.url || null,
      liquidity:asNum(p.liquidity?.usd), volume5m:asNum(p.volume?.m5), volume24h:asNum(p.volume?.h24),
      buys5m:asNum(p.txns?.m5?.buys), sells5m:asNum(p.txns?.m5?.sells) };
  } catch (e) { console.warn('[TON_DEX_LOOKUP_UNAVAILABLE] ' + short(address) + ' ' + e.message); return null; }
}
function buildAlert(token, createdAt, dex, ageMinutes) {
  const creation = createdAt ? new Date(createdAt).toISOString().replace('T',' ').replace('.000Z',' UTC') : 'زمان ایجاد از ایندکسر تأیید نشد';
  const market = dex ? [
    '├ DEX: <b>' + esc(dex.dex) + '</b>',
    '├ نقدینگی: <b>' + (dex.liquidity == null ? 'نامشخص' : '$' + Math.round(dex.liquidity).toLocaleString('en-US')) + '</b>',
    '├ حجم ۵دقیقه: <b>' + (dex.volume5m == null ? 'نامشخص' : '$' + Math.round(dex.volume5m).toLocaleString('en-US')) + '</b>',
    '├ حجم ۲۴ساعت: <b>' + (dex.volume24h == null ? 'نامشخص' : '$' + Math.round(dex.volume24h).toLocaleString('en-US')) + '</b>',
    '└ معاملات ۵دقیقه: 🟢 ' + (dex.buys5m ?? '—') + ' | 🔴 ' + (dex.sells5m ?? '—')
  ].join('\n') : '└ هنوز استخر قابل‌شناسایی در DexScreener پیدا نشد';
  return [
    '🟦 <b>NOVARA | TON JETTON EARLY DISCOVERY</b>', '━━━━━━━━━━━━━━━━━━━━',
    '🪙 <b>' + esc(token.name) + ' ($' + esc(token.symbol) + ')</b>', '',
    '📍 <b>مشخصات توکن</b>', '├ شبکه: <b>TON</b>',
    '├ Jetton Master: <code>' + esc(token.address) + '</code>',
    '├ سازنده/Admin: <code>' + esc(token.admin || 'نامشخص') + '</code>',
    '├ زمان اولین تراکنش: <b>' + esc(creation) + '</b>',
    '└ سن از اولین تراکنش: <b>' + (ageMinutes == null ? 'نامشخص' : ageMinutes.toFixed(1) + ' دقیقه') + '</b>', '',
    '🧾 <b>اطلاعات قرارداد</b>', '├ عرضه کل خام: <code>' + esc(token.supply || 'نامشخص') + '</code>',
    '├ قابلیت Mint بیشتر: <b>' + (token.mintable === true ? 'فعال' : token.mintable === false ? 'غیرفعال' : 'نامشخص') + '</b>',
    '└ Code hash: <code>' + esc(token.codeHash || 'نامشخص') + '</code>', '',
    '💧 <b>وضعیت بازار</b>', market, '',
    '🔎 <a href="https://tonviewer.com/' + encodeURIComponent(token.address) + '">مشاهده قرارداد در TON Viewer</a>',
    '🔎 <a href="https://dyor.io/token/' + encodeURIComponent(token.address) + '">بررسی در DYOR</a>',
    dex?.url ? '🔎 <a href="' + esc(dex.url) + '">مشاهده استخر در DexScreener</a>' : '',
    '━━━━━━━━━━━━━━━━━━━━',
    '⚠️ این هشدار کشف قرارداد تازه‌مشاهده‌شده است؛ به معنی تأیید اعتبار، عرضه رسمی، نقدشوندگی یا سودآوری نیست. زمان اعلام‌شده زمان اولین تراکنش ایندکس‌شده است، نه زمان‌بندی عرضه آینده.',
    '👁️ فقط پایش و اطلاع‌رسانی | بدون خرید، امضا یا سفارش.'
  ].filter(Boolean).join('\n');
}
async function main() {
  const state = await loadState();
  const payload = await getJson(BASE + '/jetton/masters?limit=' + LIMIT + '&offset=0', 18000);
  const tokens = extractMasters(payload);
  if (!tokens.length) throw new Error('TONCENTER returned no Jetton masters; API response schema may have changed.');
  // Keep API order; last_transaction_lt is not assumed to be a creation timestamp.
  const now = Date.now(); let sent = 0, newSeen = 0, unverified = 0;
  if (!state.initialized) {
    for (const token of tokens) state.seen[token.address] = { firstObservedAt:now, baseline:true, lastLt:token.lastLt };
    state.initialized = true;
    console.log('[TON_BASELINE] stored ' + tokens.length + ' currently indexed masters; historical alerts suppressed on first run.');
  } else {
    for (const token of tokens) {
      const old = state.seen[token.address];
      if (old) { old.lastLt = token.lastLt || old.lastLt; old.lastObservedAt = now; continue; }
      newSeen++;
      let createdAt = null;
      try { createdAt = await getCreationTime(token.address); }
      catch (e) { console.warn('[TON_CREATION_TIME_UNVERIFIED] ' + short(token.address) + ' ' + e.message); }
      const ageMinutes = createdAt ? (now-createdAt)/60000 : null;
      // A newly indexed master must not disappear silently just because the indexer
      // cannot resolve its first transaction yet. Only a VERIFIED old deployment is
      // excluded by the freshness window; unknown age is explicitly labelled in alert.
      if (ageMinutes != null && (ageMinutes < 0 || ageMinutes > FRESH_MINUTES)) {
        unverified++;
        state.seen[token.address] = { firstObservedAt:now, createdAt, baseline:false, notFresh:true, lastLt:token.lastLt };
        console.log('[TON_MASTER_NOT_ALERTED] ' + short(token.address) + ' age=' + ageMinutes.toFixed(1)+'m');
        continue;
      }
      const dex = await getDexInfo(token.address);
      await sendTelegram(buildAlert(token,createdAt,dex,ageMinutes));
      sent++;
      state.seen[token.address] = { firstObservedAt:now, createdAt, baseline:false, alertedAt:now, ageUnverified:ageMinutes==null, lastLt:token.lastLt };
      if (sent >= MAX_ALERTS) break;
    }
  }
  const cutoff = now - 14*24*60*60*1000;
  for (const [address,item] of Object.entries(state.seen)) if (Number(item.firstObservedAt||0) < cutoff) delete state.seen[address];
  state.lastScanAt = new Date(now).toISOString();
  await saveState(state);
  console.log('NOVARA TON JETTON HUNTER END | scanned=' + tokens.length + ' new=' + newSeen + ' alerts=' + sent + ' unverified_or_old=' + unverified + ' initialized=' + state.initialized);
}
if (process.env.HUNTER_SELF_TEST === '1') {
  const assert = (await import('node:assert/strict')).default;
  assert.equal(extractMasters({jetton_masters:[{address:'EQ'+'a'.repeat(44),admin_address:'admin',total_supply:'100',mintable:false}]}).length,1);
  assert.equal(extractMasters({jetton_masters:[]}).length,0);
  assert.equal(FRESH_MINUTES >= 1440, true);
  assert.ok(buildAlert({name:'Example',symbol:'EX',address:'EQ'+'a'.repeat(44),admin:'admin',supply:'100',mintable:false},Date.now(),null,1).includes('TON JETTON EARLY DISCOVERY'));
  console.log('TON_JETTON_SELF_TEST_OK');
} else main().catch(e => { console.error('[TON_HUNTER_FATAL] ' + (e.stack || e)); process.exitCode=1; });
