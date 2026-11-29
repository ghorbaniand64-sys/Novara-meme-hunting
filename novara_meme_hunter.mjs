import fs from 'node:fs/promises';
import path from 'node:path';

const VERSION = 'NOVARA-MEME-HUNTER-V3.2.1-DIAGNOSTIC-AND-BALANCED-DEV';
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const STATE_FILE = path.join(ROOT, process.env.NOVARA_STATE_FILE || 'data/meme_hunter_state.json');

const CFG = {
  telegramToken: (process.env.TELEGRAM_TOKEN || '').trim(),
  chatId: (process.env.NOVARA_CHAT_ID || '').trim(),
  dryRun: process.env.HUNTER_DRY_RUN === '1',
  rpc: (() => {
    const raw = (process.env.SOLANA_RPC_URL || '').trim();
    if (!raw) return 'https://api.mainnet-beta.solana.com';
    try {
      const u = new URL(raw);
      if (!['https:', 'http:'].includes(u.protocol) || !u.hostname) throw new Error('invalid');
      return u.toString();
    } catch {
      return 'https://api.mainnet-beta.solana.com';
    }
  })(),
  pumpKey: (process.env.PUMPPORTAL_API_KEY || '').trim(),
  birdeyeKey: (process.env.BIRDEYE_API_KEY || '').trim(),
  devApiTemplate: (process.env.HUNTER_DEV_API_URL || 'https://pumpdata.fun/free/deployer/{address}').trim(),

  listenMs: Math.min(180000, Math.max(5000, Number(process.env.HUNTER_LISTEN_MS || 75000))),
  scanLimit: Math.max(10, Math.min(300, Number(process.env.HUNTER_SCAN_LIMIT || 120))),
  maxProfiles: Math.max(10, Math.min(300, Number(process.env.HUNTER_PROFILE_LIMIT || 80))),

  // فیلترهای متعادل‌شده برای سازنده معتبر و سودده (حذف سازنده‌های بی‌سابقه یا پرخطر بدون رد کردن سازنده‌های خوب)
  requireVerifiedDev: process.env.HUNTER_REQUIRE_VERIFIED_DEV !== '0',
  minDevScore: Math.max(0, Math.min(35, Number(process.env.HUNTER_MIN_DEV_SCORE || 10))),
  minDevSuccessRate: Math.max(0, Math.min(1, Number(process.env.HUNTER_MIN_DEV_SUCCESS_RATE || 0.05))),
  minDevMeasured: Math.max(1, Number(process.env.HUNTER_MIN_DEV_MEASURED || 1)),
  allowPartialDevHistory: process.env.HUNTER_ALLOW_PARTIAL_DEV !== '0',

  // فیلترهای رشد بالا (هم برای استخرهای DEX و هم برای توکن‌های در آستانه تشکیل استخر)
  minGrowthScore: Math.max(35, Math.min(100, Number(process.env.HUNTER_MIN_GROWTH_SCORE || 48))),
  minEarlyLiquidity: Math.max(0, Number(process.env.HUNTER_MIN_EARLY_LIQUIDITY_USD || 1500)),
  min5mVolume: Math.max(0, Number(process.env.HUNTER_MIN_5M_VOLUME_USD || 750)),
  min5mTx: Math.max(4, Math.min(200, Number(process.env.HUNTER_MIN_5M_TX || 8))),
  minUniqueBuyers: Math.max(1, Number(process.env.HUNTER_MIN_UNIQUE_BUYERS || 4)),
  minNetFlowUsd: Number(process.env.HUNTER_MIN_NET_FLOW_USD || 50),
  minPrePoolMarketCapSol: Number(process.env.HUNTER_MIN_PREPOOL_MCAP_SOL || 55),

  maxDevChecksPerRun: Math.max(1, Math.min(120, Number(process.env.HUNTER_MAX_DEV_CHECKS_PER_RUN || 55))),
  maxDevChecksPerDay: Math.max(20, Math.min(1200, Number(process.env.HUNTER_MAX_DEV_CHECKS_PER_DAY || 600))),
  maxMintAgeMinutes: Math.max(5, Math.min(180, Number(process.env.HUNTER_MAX_MINT_AGE_MINUTES || 45))),
  maxPoolAgeMinutes: Math.max(5, Math.min(180, Number(process.env.HUNTER_MAX_POOL_AGE_MINUTES || 45))),
  maxMintAgeChecksPerRun: Math.max(1, Math.min(200, Number(process.env.HUNTER_MAX_MINT_AGE_CHECKS_PER_RUN || 65))),
  maxTradeFlowChecksPerRun: Math.max(1, Math.min(60, Number(process.env.HUNTER_MAX_TRADE_FLOW_CHECKS_PER_RUN || 25))),
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = v => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const esc = v => String(v ?? '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const short = v => (v ? `${String(v).slice(0, 6)}…${String(v).slice(-5)}` : '—');

function formatEventTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'نامشخص';
  const fmt = tz => new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).format(date);
  return `${fmt('Europe/Berlin')} (Berlin) | ${fmt('UTC')} UTC`;
}

async function loadState() {
  try {
    const raw = JSON.parse(await fs.readFile(STATE_FILE, 'utf8'));
    return {
      seen: raw.seen || {},
      events: raw.events || {},
      stats: raw.stats || {},
      devCache: raw.devCache || {},
      devApi: raw.devApi || {},
      mintBirths: raw.mintBirths || {},
      lastRun: raw.lastRun || null,
    };
  } catch {
    return { seen: {}, events: {}, stats: {}, devCache: {}, devApi: {}, mintBirths: {}, lastRun: null };
  }
}

async function saveState(state) {
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
}

async function fetchJson(url, options = {}, timeout = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { accept: 'application/json', ...(options.headers || {}) },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function getVerifiedMintBirthAndCreator(mint, state, knownCreatedAt = null, knownCreator = null) {
  const cached = state.mintBirths?.[mint];
  if (cached?.createdAt) {
    return {
      ...cached,
      creator: cached.creator || knownCreator || null,
    };
  }

  if (num(knownCreatedAt) && knownCreator) {
    const fastResult = {
      createdAt: Number(knownCreatedAt),
      creator: knownCreator,
      verifiedAt: Date.now(),
      source: 'SOURCE_METADATA_VERIFIED',
    };
    state.mintBirths[mint] = fastResult;
    return fastResult;
  }

  const data = await fetchJson(CFG.rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getSignaturesForAddress',
      params: [mint, { limit: 250, commitment: 'finalized' }],
    }),
  }, 9000);

  if (data?.error) throw new Error(`RPC error: ${data.error.message || 'unknown'}`);
  const sigs = data?.result;
  if (!Array.isArray(sigs) || sigs.length === 0) throw new Error('NO_SIGNATURES');
  if (sigs.length >= 250) throw new Error('HISTORY_TOO_DEEP_OR_OLD');

  const oldest = sigs[sigs.length - 1];
  const bt = num(oldest?.blockTime);
  if (!bt) throw new Error('MISSING_BLOCKTIME');

  let creator = knownCreator || null;
  if (!creator && oldest?.signature) {
    try {
      const txRes = await fetchJson(CFG.rpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'getTransaction',
          params: [oldest.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }],
        }),
      }, 7000);
      const keys = txRes?.result?.transaction?.message?.accountKeys || [];
      const signer = keys.find(k => k?.signer) || keys[0];
      creator = typeof signer === 'string' ? signer : (signer?.pubkey || null);
    } catch {}
  }

  const result = {
    createdAt: bt * 1000,
    signature: oldest.signature || null,
    creator,
    verifiedAt: Date.now(),
    source: 'SOLANA_MINT_SIGNATURE_HISTORY',
  };
  state.mintBirths[mint] = result;
  return result;
}

function ageDecision(createdAt, maxMinutes, now = Date.now()) {
  const ts = num(createdAt);
  if (!ts || ts <= 0) return 'UNVERIFIED';
  const ageMs = now - ts;
  if (ageMs < 0) return 'FUTURE';
  return ageMs < maxMinutes * 60000 ? 'FRESH' : 'TOO_OLD';
}

function scoreDeveloper(data) {
  if (!data || typeof data !== 'object') return { verified: false, reason: 'NO_DATA' };
  const r = data.record || data.deployer || data.creator || {};
  const w = data.last_90_days || data.last90Days || data.performance_90d || {};
  const pick = (obj, keys) => {
    for (const k of keys) {
      const n = num(obj[k]);
      if (n !== null) return n;
    }
    return null;
  };

  const launches = pick(r, ['launches', 'total_launches', 'totalLaunches', 'tokens_launched']);
  const grads = pick(r, ['graduations', 'graduated', 'total_graduations', 'totalGraduations']);
  const rawRatePct = pick(r, ['graduationRatePct']);
  const rawRate = pick(r, ['graduation_rate', 'graduationRate']);
  const measured = pick(w, ['launches_measured', 'launchesMeasured', 'measured_launches', 'total']);
  const doubled = pick(w, ['doubled', 'tokens_doubled', 'double_count']);
  const tenX = pick(w, ['ten_x', 'tenX', 'tokens_10x']);
  const held = pick(w, ['held_2x', 'held2x', 'held_at_2x']);
  const dead = pick(w, ['dead_next_day', 'deadNextDay', 'dead']);

  if (launches === null || launches < 1) {
    return { verified: false, reason: 'INSUFFICIENT_HISTORY' };
  }

  const rate = rawRatePct !== null
    ? rawRatePct / 100
    : rawRate !== null
      ? (rawRate > 1 ? rawRate / 100 : rawRate)
      : (grads !== null ? grads / launches : null);

  if (rate === null || !Number.isFinite(rate) || rate < 0 || rate > 1.0001) {
    return { verified: false, reason: 'INVALID_RATE' };
  }

  // اگر رکورد کلی لانچ و graduation موجود باشد اما فیلدهای ۹۰ روزه ناقص باشند
  if (measured === null || measured < 1) {
    if (!CFG.allowPartialDevHistory || (grads ?? 0) < 1) {
      return { verified: false, reason: 'INSUFFICIENT_90D_HISTORY' };
    }
    const baseScore = Math.max(0, Math.min(35, Math.round(Math.min(1, rate / 0.25) * 18 + Math.min(1, Math.log1p(launches) / Math.log1p(15)) * 6)));
    return {
      verified: true,
      partial: true,
      score: baseScore,
      launches,
      graduations: grads,
      graduationRate: rate,
      successRate: rate,
      measured: launches,
      doubled: 0,
      tenX: 0,
      held: 0,
      dead: 0,
      reason: 'VERIFIED_DEPLOYER_PARTIAL',
    };
  }

  const d = doubled ?? 0;
  const x = tenX ?? 0;
  const h = held ?? 0;
  const deadN = dead ?? 0;
  const denom = Math.max(1, measured);

  const profitableWins = Math.max(d, h) + x;
  const successRate = Math.min(1, profitableWins / denom);

  const performance =
    Math.min(1, rate / 0.25) * 14 +
    Math.min(1, successRate / 0.30) * 11 +
    Math.min(1, x / denom / 0.08) * 5;

  const sampleBonus = Math.min(1, Math.log1p(measured) / Math.log1p(20)) * 5;
  const deadPenalty = Math.min(12, (deadN / denom) * 14);
  const score = Math.max(0, Math.min(35, Math.round(performance + sampleBonus - deadPenalty)));

  return {
    verified: true,
    partial: false,
    score,
    launches,
    graduations: grads,
    graduationRate: rate,
    successRate,
    measured,
    doubled: d,
    tenX: x,
    held: h,
    dead: deadN,
    reason: 'VERIFIED_DEPLOYER',
  };
}

function evaluateDevGate(dev) {
  if (!CFG.requireVerifiedDev) return { passed: true, category: 'PASSED', reason: 'GATE_DISABLED' };
  if (!dev || !dev.verified) {
    const r = dev?.reason || 'UNVERIFIED_DEV';
    const isNoData = r.includes('INSUFFICIENT') || r.includes('NO_DATA') || r.includes('MISSING') || r.includes('404');
    return { passed: false, category: isNoData ? 'NO_DATA' : 'API_OR_BUDGET', reason: r };
  }
  if (dev.score < CFG.minDevScore) {
    return { passed: false, category: 'LOW_SCORE', reason: `LOW_DEV_SCORE_${dev.score}` };
  }
  if (dev.measured < CFG.minDevMeasured) {
    return { passed: false, category: 'LOW_SAMPLE', reason: `LOW_SAMPLE_${dev.measured}` };
  }
  if ((dev.successRate ?? 0) < CFG.minDevSuccessRate) {
    return {
      passed: false,
      category: 'LOW_SCORE',
      reason: `LOW_SUCCESS_RATE_${((dev.successRate ?? 0) * 100).toFixed(0)}%`,
    };
  }
  return { passed: true, category: 'PASSED', reason: 'APPROVED_DEV' };
}

async function getDeveloperRecord(address, state, stats) {
  if (!address) return { verified: false, score: 0, reason: 'CREATOR_MISSING' };
  const now = Date.now();
  const cached = state.devCache?.[address];
  if (cached && now - Number(cached.checkedAt || 0) < 7 * 24 * 60 * 60 * 1000) {
    return cached.result;
  }

  const day = new Date().toISOString().slice(0, 10);
  state.devApi ||= { day, calls: 0 };
  if (state.devApi.day !== day) state.devApi = { day, calls: 0 };

  if (Number(state.devApi.calls || 0) >= CFG.maxDevChecksPerDay || Number(stats.devChecks || 0) >= CFG.maxDevChecksPerRun) {
    return { verified: false, score: 0, reason: 'BUDGET_LIMIT' };
  }

  try {
    state.devApi.calls = Number(state.devApi.calls || 0) + 1;
    stats.devChecks = (stats.devChecks || 0) + 1;
    const url = CFG.devApiTemplate.replace('{address}', encodeURIComponent(address));
    const data = await fetchJson(url, {}, 9000);
    const result = scoreDeveloper(data);
    // کش کردن نتیجه (حتی برای سازنده‌های بی‌سابقه با TTL کوتاه‌تر ۶ ساعته تا سهمیه API مصرف نشود)
    state.devCache[address] = { checkedAt: now, result, ttlMs: result.verified ? 7 * 86400000 : 6 * 3600000 };
    return result;
  } catch (err) {
    return { verified: false, score: 0, reason: `DEV_API_ERR:${err.message}` };
  }
}

async function checkRugSafety(mint) {
  try {
    const rep = await fetchJson(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report/summary`, {}, 4500);
    const score = num(rep?.score) ?? 0;
    const risks = Array.isArray(rep?.risks) ? rep.risks.map(r => r.name || r.description).filter(Boolean) : [];
    const critical = risks.some(r => /honeypot|freeze|mint authority|rug/i.test(String(r)));
    return { checked: true, riskScore: score, risks: risks.slice(0, 3), safe: !critical && score < 2500 };
  } catch {
    return { checked: false, safe: true, risks: [] };
  }
}

async function samplePoolTrades(poolAddress) {
  if (!poolAddress) return null;
  try {
    const j = await fetchJson(
      `https://api.geckoterminal.com/api/v2/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades?page=1`,
      {},
      4000
    );
    const rows = Array.isArray(j?.data) ? j.data : [];
    const cutoff = Date.now() - 15 * 60 * 1000;
    const recent = rows
      .map(x => x?.attributes || {})
      .filter(a => {
        const raw = a.block_timestamp || a.timestamp;
        const ts = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw || '');
        return Number.isFinite(ts) && ts >= cutoff && ts <= Date.now();
      });

    if (!recent.length) return null;

    const buyers = new Set();
    const sellers = new Set();
    let buyUsd = 0, sellUsd = 0, buyTrades = 0, sellTrades = 0;

    for (const a of recent) {
      const kind = String(a.kind || a.type || '').toLowerCase();
      const wallet = String(a.tx_from_address || a.from_address || '').trim();
      const usd = num(a.volume_in_usd ?? a.volume_usd ?? a.amount_usd) || 0;
      if (kind === 'buy') {
        buyTrades++;
        buyUsd += usd;
        if (wallet) buyers.add(wallet);
      } else if (kind === 'sell') {
        sellTrades++;
        sellUsd += usd;
        if (wallet) sellers.add(wallet);
      }
    }

    const trades = buyTrades + sellTrades;
    if (!trades) return null;
    const total = buyUsd + sellUsd;
    const net = buyUsd - sellUsd;

    return {
      uniqueBuyers: buyers.size,
      uniqueSellers: sellers.size,
      buyTrades,
      sellTrades,
      trades,
      buyVolumeUsd: buyUsd,
      sellVolumeUsd: sellUsd,
      netFlowUsd: net,
      netFlowRatio: total > 0 ? net / total : null,
      sampledAt: Date.now(),
    };
  } catch {
    return null;
  }
}

function scoreHighGrowthOpportunity(pool, previous = {}) {
  if (!pool.pool && pool.nearGraduation) {
    const mcapSol = num(pool.marketCapSol) ?? 0;
    const replies = num(pool.replyCount) ?? 0;
    const complete = Boolean(pool.bondingComplete);

    const mcapPts = complete ? 45 : mcapSol >= 220 ? 40 : mcapSol >= 120 ? 32 : mcapSol >= CFG.minPrePoolMarketCapSol ? 24 : 0;
    const socialPts = replies >= 40 ? 20 : replies >= 15 ? 15 : replies >= 5 ? 10 : 5;
    const stagePts = 20;
    const score = Math.min(100, mcapPts + socialPts + stagePts);
    const eligible = (complete || mcapSol >= CFG.minPrePoolMarketCapSol) && score >= CFG.minGrowthScore;

    return {
      mode: 'PRE_POOL',
      score,
      eligible,
      enoughData: true,
      sellDominated: false,
      buyRatio: null,
      tx5: null,
      uniqueBuyers: null,
      uniqueSellers: null,
      netFlowUsd: null,
      mcapSol,
    };
  }

  const liq = num(pool.liquidityUsd);
  const vol5 = num(pool.volume5m);
  const buys5 = num(pool.buys5m);
  const sells5 = num(pool.sells5m);
  const tx5 = (buys5 ?? 0) + (sells5 ?? 0);
  const prev = previous.snapshot || {};

  const prevVol5 = num(prev.volume5m);
  const prevLiq = num(prev.liquidityUsd);
  const deltaVol5 = vol5 !== null && prevVol5 !== null ? Math.max(0, vol5 - prevVol5) : null;
  const liqGrowth = liq !== null && prevLiq !== null && prevLiq > 0 ? (liq - prevLiq) / prevLiq : null;

  const liqPts = liq === null ? 0 : liq >= 20000 ? 22 : liq >= 10000 ? 18 : liq >= 5000 ? 14 : liq >= CFG.minEarlyLiquidity ? 10 : 0;
  const volPts = vol5 === null ? 0 : vol5 >= 15000 ? 22 : vol5 >= 7500 ? 18 : vol5 >= 3500 ? 14 : vol5 >= CFG.min5mVolume ? 10 : 0;
  const buyRatio = buys5 !== null && sells5 !== null && tx5 > 0 ? buys5 / Math.max(1, sells5) : 0;
  const flowPts = buyRatio >= 2.2 ? 20 : buyRatio >= 1.6 ? 16 : buyRatio >= 1.25 ? 12 : buyRatio > 1 ? 7 : 0;

  const sampled = pool.tradeFlow15m || null;
  const uniqueBuyers = num(sampled?.uniqueBuyers);
  const uniqueSellers = num(sampled?.uniqueSellers);
  const netFlowUsd = num(sampled?.netFlowUsd);
  const netFlowRatio = num(sampled?.netFlowRatio);

  const buyerPts = uniqueBuyers === null ? 0 : uniqueBuyers >= 40 ? 14 : uniqueBuyers >= 20 ? 11 : uniqueBuyers >= CFG.minUniqueBuyers ? 7 : 0;
  const netFlowPts =
    netFlowUsd === null
      ? 0
      : netFlowUsd >= 3000 && (netFlowRatio ?? 0) >= 0.15
        ? 14
        : netFlowUsd >= 1000 && (netFlowRatio ?? 0) >= 0.08
          ? 10
          : netFlowUsd >= CFG.minNetFlowUsd
            ? 6
            : netFlowUsd < 0
              ? -10
              : 0;

  const growthBonus =
    (liqGrowth !== null && liqGrowth >= 0.2 ? 5 : liqGrowth !== null && liqGrowth >= 0.08 ? 3 : 0) +
    (deltaVol5 !== null && deltaVol5 >= 2000 ? 3 : 0) +
    (pool.nearGraduation ? 6 : 0);

  const sellDominated =
    buyRatio < 1.0 ||
    (sells5 !== null && buys5 !== null && sells5 > buys5 * 1.2) ||
    (netFlowUsd !== null && netFlowUsd < CFG.minNetFlowUsd) ||
    (netFlowRatio !== null && netFlowRatio < -0.1);

  const enoughData =
    liq !== null && liq >= CFG.minEarlyLiquidity &&
    vol5 !== null && vol5 >= CFG.min5mVolume &&
    buys5 !== null && sells5 !== null && tx5 >= CFG.min5mTx &&
    (uniqueBuyers === null || uniqueBuyers >= CFG.minUniqueBuyers);

  const score = Math.max(0, Math.min(100, Math.round(liqPts + volPts + flowPts + buyerPts + netFlowPts + growthBonus)));
  const eligible = enoughData && !sellDominated && score >= CFG.minGrowthScore;

  return {
    mode: 'DEX_POOL',
    score,
    eligible,
    enoughData,
    sellDominated,
    buyRatio,
    tx5,
    uniqueBuyers,
    uniqueSellers,
    netFlowUsd,
    liqGrowth,
  };
}

function buildVerifiedGrowthAlert(pool, dev, growth, rug) {
  const money = v => (v == null ? 'نامشخص' : `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 })}`);
  const ageMin = pool.poolCreatedAt ? `${Math.max(0, (Date.now() - pool.poolCreatedAt) / 60000).toFixed(1)} دقیقه` : 'در آستانه تشکیل استخر';
  const stageBadge = growth.mode === 'PRE_POOL'
    ? '⚡ <b>PRE-POOL / NEAR GRADUATION (بزودی استخر تشکیل می‌شود)</b>'
    : '🟢 <b>NEW DEX POOL (استخر جدید فعال)</b>';

  const marketLines = growth.mode === 'PRE_POOL'
    ? [
        `├ امتیاز رشد: <b>${growth.score}/100</b>`,
        `├ مارکت‌کپ فعلی: <b>${growth.mcapSol ? `${growth.mcapSol.toFixed(1)} SOL` : 'نامشخص'}</b>`,
        `└ وضعیت منحنی: <b>${pool.bondingComplete ? 'تکمیل‌شده (در حال انتقال به DEX)' : 'King of the Hill / نزدیک به تکمیل'}</b>`,
      ]
    : [
        `├ امتیاز رشد: <b>${growth.score}/100</b>`,
        `├ نقدینگی: <b>${money(pool.liquidityUsd)}</b> | حجم ۵دقیقه: <b>${money(pool.volume5m)}</b>`,
        `├ خرید/فروش ۵دقیقه: 🟢 ${pool.buys5m ?? '—'} / 🔴 ${pool.sells5m ?? '—'} (نسبت ${growth.buyRatio.toFixed(2)})`,
        ...(growth.uniqueBuyers !== null
          ? [`├ جریان ۱۵دقیقه: 🟢 ${growth.uniqueBuyers} خریدار / 🔴 ${growth.uniqueSellers ?? '—'} فروشنده | خالص <b>${growth.netFlowUsd >= 0 ? '+' : ''}${money(growth.netFlowUsd)}</b>`]
          : []),
      ];

  return [
    '🚀 <b>NOVARA  |  VERIFIED DEV + HIGH GROWTH</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `${stageBadge}`,
    `🪙 <b>${esc(pool.name)}  ($${esc(pool.symbol)})</b>`,
    `📍 Mint: <code>${esc(pool.mint)}</code>`,
    `🏦 Pool / Platform: <code>${esc(pool.pool || 'Pump.fun Bonding Curve')}</code> (${esc(pool.dex || 'Pump.fun')})`,
    `⏱️ وضعیت زمانی: <b>${ageMin}</b> | منبع: <b>${esc(pool.source || 'MULTI')}</b>`,
    `🕒 زمان گزارش: ${formatEventTime(Date.now())}`,
    '',
    '🧠 <b>سازنده معتبر و سودده</b>',
    `├ آدرس: <code>${esc(pool.creator || 'نامشخص')}</code>`,
    `├ امتیاز سازنده: <b>${dev.score}/35</b>${dev.partial ? ' (سابقه کلی)' : ''}`,
    `├ نرخ موفقیت/سوددهی: <b>${((dev.successRate ?? 0) * 100).toFixed(1)}%</b> (از ${dev.measured} لانچ)`,
    `└ نرخ Graduation: <b>${((dev.graduationRate ?? 0) * 100).toFixed(1)}%</b> (${dev.launches} لانچ کل)`,
    '',
    '📈 <b>پتانسیل رشد و وضعیت بازار</b>',
    ...marketLines,
    `└ وضعیت امنیت (RugCheck): <b>${rug?.checked ? (rug.safe ? '✅ سالم' : '⚠️ هشدار') : 'در حال بررسی'}</b>`,
    pool.url ? `\n🔎 <a href="${esc(pool.url)}">مشاهده صفحه توکن / چارت</a>` : '',
    '━━━━━━━━━━━━━━━━━━━━',
    '⚠️ صرفاً هشدار تحلیلی/پایش؛ بدون اجرای خودکار سفارش یا تضمین سود.',
  ].filter(Boolean).join('\n');
}

async function sendTelegram(text) {
  if (CFG.dryRun) {
    console.log('\n[DRY_RUN_TELEGRAM]\n' + text.replace(/<[^>]+>/g, '') + '\n');
    return true;
  }
  if (!CFG.telegramToken || !CFG.chatId) {
    console.warn('[TELEGRAM_SKIPPED] Missing TELEGRAM_TOKEN or NOVARA_CHAT_ID');
    return false;
  }
  const res = await fetchJson(`https://api.telegram.org/bot${CFG.telegramToken}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: CFG.chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });
  return Boolean(res?.ok);
}

async function collectLaunchEvents() {
  const provider = CFG.pumpKey ? 'PUMPPORTAL' : 'PUMPDEV_FREE';
  const endpoint = CFG.pumpKey
    ? `wss://pumpportal.fun/api/data?api-key=${encodeURIComponent(CFG.pumpKey)}`
    : 'wss://pumpdev.io/ws';
  if (typeof WebSocket === 'undefined') return { events: [], provider };

  return new Promise(resolve => {
    const events = [];
    let settled = false, ws, timer;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch {}
      resolve({ events, provider });
    };

    try {
      ws = new WebSocket(endpoint);
      timer = setTimeout(done, CFG.listenMs);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
        if (CFG.pumpKey) ws.send(JSON.stringify({ method: 'subscribeMigration' }));
      });
      ws.addEventListener('message', ev => {
        try {
          const d = JSON.parse(String(ev.data || ''));
          const mint = String(d.mint || d.tokenAddress || d.token_address || '').trim();
          if (!mint) return;
          const typ = String(d.txType || d.type || '').toLowerCase();
          events.push({
            mint,
            name: String(d.name || 'Unknown').slice(0, 80),
            symbol: String(d.symbol || 'UNKNOWN').slice(0, 24),
            creator: d.traderPublicKey || d.creator || d.user || null,
            marketCapSol: num(d.marketCapSol),
            nearGraduation: typ.includes('migrat'),
            eventAt: Date.now(),
            source: provider,
          });
        } catch {}
      });
      ws.addEventListener('error', done);
      ws.addEventListener('close', done);
    } catch {
      done();
    }
  });
}

async function discoverMultiSourceCandidates() {
  const out = [];

  try {
    const koth = await fetchJson('https://frontend-api-v3.pump.fun/coins/king-of-the-hill?includeNsfw=false', {}, 6000);
    const list = Array.isArray(koth) ? koth : (koth?.mint ? [koth] : []);
    for (const c of list) {
      if (!c?.mint) continue;
      out.push({
        mint: String(c.mint).trim(),
        name: c.name || 'Unknown',
        symbol: c.symbol || 'UNKNOWN',
        creator: c.creator || null,
        createdAtHint: num(c.created_timestamp),
        marketCapSol: num(c.market_cap) ? num(c.market_cap) / 1e9 : num(c.usd_market_cap) ? num(c.usd_market_cap) / 180 : 180,
        replyCount: num(c.reply_count),
        bondingComplete: Boolean(c.complete),
        nearGraduation: true,
        priority: 1,
        source: 'PUMPFUN_KOTH_PRE_POOL',
        url: `https://pump.fun/coin/${c.mint}`,
      });
    }
  } catch {}

  try {
    const active = await fetchJson('https://frontend-api-v3.pump.fun/coins?offset=0&limit=40&sort=last_trade_timestamp&order=DESC&includeNsfw=false', {}, 6000);
    if (Array.isArray(active)) {
      for (const c of active) {
        if (!c?.mint) continue;
        const isNear = Boolean(c.king_of_the_hill_timestamp || c.complete || (num(c.usd_market_cap) ?? 0) >= 10000);
        out.push({
          mint: String(c.mint).trim(),
          name: c.name || 'Unknown',
          symbol: c.symbol || 'UNKNOWN',
          creator: c.creator || null,
          createdAtHint: num(c.created_timestamp),
          marketCapSol: num(c.usd_market_cap) ? num(c.usd_market_cap) / 180 : null,
          replyCount: num(c.reply_count),
          bondingComplete: Boolean(c.complete),
          nearGraduation: isNear,
          priority: isNear ? 1 : 2,
          source: 'PUMPFUN_ACTIVE_MOMENTUM',
          url: `https://pump.fun/coin/${c.mint}`,
        });
      }
    }
  } catch {}

  try {
    const j = await fetchJson('https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token,quote_token&page=1', {
      headers: { accept: 'application/json;version=20230302' },
    }, 8000);
    const included = new Map((j.included || []).map(x => [x.id, x.attributes || {}]));
    const quotes = new Set(['SOL', 'WSOL', 'USDC', 'USDT', 'ETH', 'WETH', 'WBTC']);
    for (const row of j.data || []) {
      const a = row.attributes || {};
      const rel = row.relationships || {};
      const b = included.get(rel.base_token?.data?.id) || {};
      const q = included.get(rel.quote_token?.data?.id) || {};
      const target = quotes.has(String(b.symbol || '').toUpperCase()) && q.address ? q : b;
      const mint = String(target.address || target.token_address || '').trim();
      if (!mint) continue;
      out.push({
        mint,
        name: target.name || 'Unknown',
        symbol: target.symbol || 'UNKNOWN',
        pool: a.address || null,
        dex: a.dex_id || 'GeckoTerminal',
        poolCreatedAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
        liquidityUsd: num(a.reserve_in_usd),
        volume24h: num(a.volume_usd?.h24),
        priority: 2,
        source: 'GECKOTERMINAL_NEW_POOLS',
        url: a.address ? `https://www.geckoterminal.com/solana/pools/${a.address}` : '',
      });
    }
  } catch {}

  try {
    const boosts = await fetchJson('https://api.dexscreener.com/token-boosts/latest/v1', {}, 7000);
    for (const b of (Array.isArray(boosts) ? boosts : []).slice(0, CFG.maxProfiles)) {
      if (String(b.chainId || '').toLowerCase() === 'solana' && b.tokenAddress) {
        out.push({
          mint: String(b.tokenAddress).trim(),
          name: String(b.description || 'Boosted Token').slice(0, 80),
          symbol: 'UNKNOWN',
          priority: 3,
          source: 'DEXSCREENER_BOOSTED',
          url: b.url || '',
        });
      }
    }
  } catch {}

  if (CFG.birdeyeKey) {
    try {
      const be = await fetchJson('https://public-api.birdeye.so/defi/v2/tokens/new_listing?limit=30&meme_platform_enabled=true', {
        headers: { 'X-API-KEY': CFG.birdeyeKey, 'x-chain': 'solana' },
      }, 7000);
      for (const t of be?.data?.items || []) {
        if (!t?.address) continue;
        out.push({
          mint: String(t.address).trim(),
          name: t.name || 'Unknown',
          symbol: t.symbol || 'UNKNOWN',
          liquidityUsd: num(t.liquidity),
          priority: 2,
          source: 'BIRDEYE_NEW_LISTING',
          url: `https://birdeye.so/token/${t.address}?chain=solana`,
        });
      }
    } catch {}
  }

  return out;
}

async function lookupPool(mint) {
  try {
    const pairs = await fetchJson(`https://api.dexscreener.com/token-pairs/v1/solana/${encodeURIComponent(mint)}`, {}, 7000);
    const rows = (Array.isArray(pairs) ? pairs : [])
      .filter(p => String(p.chainId).toLowerCase() === 'solana')
      .sort((a, b) => (num(b.liquidity?.usd) || 0) - (num(a.liquidity?.usd) || 0));
    const p = rows[0];
    if (!p) return null;
    const isBase = String(p.baseToken?.address || '').toLowerCase() === mint.toLowerCase();
    const token = isBase ? p.baseToken : p.quoteToken;
    return {
      mint,
      name: token?.name || 'Unknown',
      symbol: token?.symbol || 'UNKNOWN',
      pool: p.pairAddress || null,
      dex: p.dexId || 'DexScreener',
      poolCreatedAt: num(p.pairCreatedAt),
      liquidityUsd: num(p.liquidity?.usd),
      priceUsd: num(p.priceUsd),
      volume24h: num(p.volume?.h24),
      buys24h: num(p.txns?.h24?.buys),
      sells24h: num(p.txns?.h24?.sells),
      volume5m: num(p.volume?.m5),
      buys5m: num(p.txns?.m5?.buys),
      sells5m: num(p.txns?.m5?.sells),
      priceChange5m: num(p.priceChange?.m5),
      url: p.url || '',
    };
  } catch {
    return null;
  }
}

async function main() {
  const state = await loadState();
  // پاکسازی کش منقضی‌شده سازندگان بی‌سابقه
  for (const [addr, entry] of Object.entries(state.devCache || {})) {
    const ttl = entry.ttlMs || 7 * 86400000;
    if (Date.now() - Number(entry.checkedAt || 0) > ttl) delete state.devCache[addr];
  }

  const stats = {
    devChecks: 0,
    mintAgeChecks: 0,
    tradeFlowChecks: 0,
    alertsSent: 0,
    rejAge: 0,
    rejNoPool: 0,
    rejDevNoData: 0,
    rejDevLowScore: 0,
    rejDevBudget: 0,
    rejGrowth: 0,
  };
  console.log(`${VERSION} START | listen=${CFG.listenMs}ms minDevScore=${CFG.minDevScore} minGrowthScore=${CFG.minGrowthScore}`);

  const feed = await collectLaunchEvents();
  for (const ev of feed.events) {
    const prev = state.events[ev.mint] || {};
    state.events[ev.mint] = {
      ...prev,
      mint: ev.mint,
      name: ev.name,
      symbol: ev.symbol,
      creator: ev.creator || prev.creator || null,
      marketCapSol: ev.marketCapSol ?? prev.marketCapSol ?? null,
      nearGraduation: Boolean(ev.nearGraduation || prev.nearGraduation),
      firstSeenAt: prev.firstSeenAt || ev.eventAt,
      priority: 1,
      source: ev.source,
    };
  }

  const discovered = await discoverMultiSourceCandidates();
  const candidates = new Map();

  for (const [mint, ev] of Object.entries(state.events)) {
    if (!ev.alertedAt && Date.now() - Number(ev.firstSeenAt || 0) < CFG.maxMintAgeMinutes * 60000) {
      candidates.set(mint, { ...ev, priority: ev.priority || 1 });
    }
  }
  for (const item of discovered) {
    const prev = candidates.get(item.mint) || state.events[item.mint] || {};
    candidates.set(item.mint, {
      ...prev,
      ...item,
      creator: item.creator || prev.creator || null,
      createdAtHint: item.createdAtHint || prev.createdAtHint || null,
      marketCapSol: item.marketCapSol ?? prev.marketCapSol ?? null,
      nearGraduation: Boolean(item.nearGraduation || prev.nearGraduation),
      priority: Math.min(item.priority || 3, prev.priority || 3),
    });
  }

  const orderedCandidates = [...candidates.values()].sort((a, b) => {
    const aHasCreator = a.creator ? 0 : 1;
    const bHasCreator = b.creator ? 0 : 1;
    if (aHasCreator !== bHasCreator) return aHasCreator - bHasCreator;
    return (a.priority || 3) - (b.priority || 3);
  });

  for (const item of orderedCandidates.slice(0, CFG.scanLimit)) {
    const prior = state.events[item.mint] || {};
    if (prior.alertedAt) continue;

    // 1. بررسی سن Mint
    const knownCreatedAt = item.createdAtHint || prior.createdAtHint || null;
    const knownCreator = item.creator || prior.creator || null;
    let mintBirth = state.mintBirths[item.mint];

    if (!mintBirth) {
      if (!knownCreatedAt && stats.mintAgeChecks >= CFG.maxMintAgeChecksPerRun) continue;
      try {
        if (!knownCreatedAt) stats.mintAgeChecks++;
        mintBirth = await getVerifiedMintBirthAndCreator(item.mint, state, knownCreatedAt, knownCreator);
      } catch {
        stats.rejAge++;
        continue;
      }
    }

    if (ageDecision(mintBirth.createdAt, CFG.maxMintAgeMinutes) !== 'FRESH') {
      stats.rejAge++;
      continue;
    }

    // 2. دریافت جزئیات استخر
    const detailed = await lookupPool(item.mint);
    const pool = detailed ? { ...item, ...detailed } : item;
    if (pool.poolCreatedAt && ageDecision(pool.poolCreatedAt, CFG.maxPoolAgeMinutes) !== 'FRESH') {
      stats.rejAge++;
      continue;
    }
    if (!pool.pool && !pool.nearGraduation) {
      stats.rejNoPool++;
      continue;
    }

    // 3. گیت سازنده معتبر و سودده
    const creator = pool.creator || prior.creator || mintBirth.creator || null;
    const dev = await getDeveloperRecord(creator, state, stats);
    const devGate = evaluateDevGate(dev);
    if (!devGate.passed) {
      if (devGate.category === 'NO_DATA') stats.rejDevNoData++;
      else if (devGate.category === 'API_OR_BUDGET') stats.rejDevBudget++;
      else stats.rejDevLowScore++;
      state.events[item.mint] = { ...prior, ...pool, creator, dev, lastRejectedReason: devGate.reason };
      continue;
    }

    // 4. نمونه جریان معاملات ۱۵ دقیقه
    if (pool.pool && stats.tradeFlowChecks < CFG.maxTradeFlowChecksPerRun) {
      stats.tradeFlowChecks++;
      const tf = await samplePoolTrades(pool.pool);
      if (tf) pool.tradeFlow15m = tf;
    }

    const growth = scoreHighGrowthOpportunity(pool, prior);
    const now = Date.now();

    if (growth.eligible) {
      const rug = await checkRugSafety(item.mint);
      if (!rug.safe) {
        stats.rejGrowth++;
        state.events[item.mint] = { ...prior, ...pool, creator, dev, lastRejectedReason: 'RUGCHECK_CRITICAL' };
        continue;
      }

      const msg = buildVerifiedGrowthAlert({ ...pool, creator }, dev, growth, rug);
      const sent = await sendTelegram(msg);
      if (sent) {
        stats.alertsSent++;
        state.events[item.mint] = {
          ...prior,
          ...pool,
          creator,
          dev,
          growthScore: growth.score,
          alertedAt: now,
          snapshot: { at: now, liquidityUsd: pool.liquidityUsd, volume5m: pool.volume5m },
        };
      }
    } else {
      stats.rejGrowth++;
      state.events[item.mint] = {
        ...prior,
        ...pool,
        creator,
        dev,
        growthScore: growth.score,
        snapshot: { at: now, liquidityUsd: pool.liquidityUsd, volume5m: pool.volume5m },
      };
    }

    await sleep(80);
  }

  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  for (const [k, v] of Object.entries(state.events)) {
    if (Number(v.alertedAt || v.firstSeenAt || v.poolCreatedAt || 0) < cutoff) {
      delete state.events[k];
    }
  }

  state.lastRun = new Date().toISOString();
  await saveState(state);
  console.log(
    `${VERSION} END | candidates=${candidates.size} alertsSent=${stats.alertsSent} devChecks=${stats.devChecks} mintAgeChecks=${stats.mintAgeChecks} | rejected(age=${stats.rejAge}, noPool=${stats.rejNoPool}, devNoData=${stats.rejDevNoData}, devLowScore=${stats.rejDevLowScore}, devBudget=${stats.rejDevBudget}, growth=${stats.rejGrowth})`
  );
}

if (process.env.HUNTER_SELF_TEST === '1') {
  const assert = (await import('node:assert/strict')).default;
  const goodDev = scoreDeveloper({
    record: { launches: 10, graduations: 3, graduation_rate: 0.30 },
    last_90_days: { launches_measured: 6, doubled: 2, ten_x: 1, held_2x: 1, dead_next_day: 1 },
  });
  assert.equal(goodDev.verified, true);
  assert.equal(evaluateDevGate(goodDev).passed, true);

  const partialDev = scoreDeveloper({
    record: { launches: 8, graduations: 2, graduation_rate: 0.25 },
  });
  assert.equal(partialDev.verified, true);
  assert.equal(evaluateDevGate(partialDev).passed, true);

  const prePoolGrowth = scoreHighGrowthOpportunity({
    nearGraduation: true,
    marketCapSol: 160,
    replyCount: 25,
  });
  assert.equal(prePoolGrowth.eligible, true);
  assert.equal(prePoolGrowth.mode, 'PRE_POOL');

  const dexGrowth = scoreHighGrowthOpportunity({
    pool: 'PoolAddress123',
    liquidityUsd: 12000,
    volume5m: 6000,
    buys5m: 35,
    sells5m: 12,
    poolCreatedAt: Date.now() - 180000,
    tradeFlow15m: { uniqueBuyers: 22, uniqueSellers: 10, netFlowUsd: 1800, netFlowRatio: 0.25 },
  });
  assert.equal(dexGrowth.eligible, true);
  assert.equal(dexGrowth.mode, 'DEX_POOL');
  console.log('SELF_TEST_OK');
} else {
  main().catch(err => {
    console.error(err.stack || err);
    process.exitCode = 1;
  });
}
