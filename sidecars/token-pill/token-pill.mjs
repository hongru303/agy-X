import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Minimal Antigravity bottom-bar Token Pill daemon.
 * Uses Node 22+ / agy-node built-in fetch and WebSocket (zero external dependencies).
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HISTORY_DIR = path.join(os.homedir(), '.agy-x', 'history');
const DEFAULT_USD_TO_CNY = 6.6797;
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

let fxCache = {
  rate: DEFAULT_USD_TO_CNY,
  source: 'fallback',
  updatedAt: '2026-12-08',
  fetchedAt: 0,
};
let fxInFlight = null;
const savedHistorySig = new Map();

async function fetchUsdToCnyRate() {
  const now = Date.now();
  if (fxCache.fetchedAt > 0 && now - fxCache.fetchedAt < FX_CACHE_TTL_MS) {
    return { rate: fxCache.rate, source: fxCache.source, updatedAt: fxCache.updatedAt };
  }
  if (fxInFlight) return fxInFlight;

  fxInFlight = (async () => {
    const endpoints = [
      {
        url: 'https://open.er-api.com/v6/latest/USD',
        parse: (d) => ({ rate: Number(d?.rates?.CNY), updatedAt: String(d?.time_last_update_utc || '') }),
      },
      {
        url: 'https://api.frankfurter.app/latest?from=USD&to=CNY',
        parse: (d) => ({ rate: Number(d?.rates?.CNY), updatedAt: String(d?.date || '') }),
      },
    ];
    for (const ep of endpoints) {
      try {
        const res = await fetch(ep.url, { signal: AbortSignal.timeout(2200) });
        if (!res.ok) continue;
        const data = await res.json();
        const parsed = ep.parse(data);
        if (Number.isFinite(parsed.rate) && parsed.rate > 1 && parsed.rate < 20) {
          fxCache = {
            rate: parsed.rate,
            source: 'live',
            updatedAt: parsed.updatedAt || new Date().toISOString().slice(0, 10),
            fetchedAt: Date.now(),
          };
          return { rate: fxCache.rate, source: fxCache.source, updatedAt: fxCache.updatedAt };
        }
      } catch {}
    }
    fxCache.fetchedAt = Date.now();
    return { rate: fxCache.rate, source: fxCache.source, updatedAt: fxCache.updatedAt };
  })().finally(() => {
    fxInFlight = null;
  });

  return fxInFlight;
}

function persistConversationHistory(payload) {
  try {
    if (!payload?.cascadeId || !Array.isArray(payload.turns) || payload.turns.length === 0) return;
    const sig = `${payload.calls}:${payload.totalTokens}:${payload.turns.length}`;
    if (savedHistorySig.get(payload.cascadeId) === sig) return;
    savedHistorySig.set(payload.cascadeId, sig);

    fs.mkdirSync(HISTORY_DIR, { recursive: true });
    const safeId = String(payload.cascadeId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const filePath = path.join(HISTORY_DIR, `${safeId}.json`);
    const rate = payload.exchangeRate?.rate || DEFAULT_USD_TO_CNY;
    const record = {
      cascadeId: payload.cascadeId,
      conversationTitle: payload.conversationTitle || '',
      updatedAt: new Date().toISOString(),
      exchangeRate: payload.exchangeRate,
      calls: payload.calls,
      totalTokens: payload.totalTokens,
      costUsd: payload.costUsd,
      costCny: payload.costUsd * rate,
      cacheSavedUsd: payload.cacheSavedUsd,
      cacheSavedCny: payload.cacheSavedUsd * rate,
      turns: payload.turns.map((t) => ({
        ...t,
        costCny: t.costUsd * rate,
        cacheSavedCny: t.cacheSavedUsd * rate,
      })),
    };
    fs.promises.writeFile(filePath, JSON.stringify(record, null, 2), 'utf8').catch(() => {});
  } catch {}
}

function findAgyNodeBinary() {
  const candidates = [];
  if (process.env.AGY_NODE_BIN) candidates.push(process.env.AGY_NODE_BIN);
  if (process.platform === 'darwin') {
    candidates.push(
      path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'bin', 'agy-node'),
      '/Applications/Antigravity.app/Contents/Resources/app/bin/agy-node'
    );
  } else if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    candidates.push(
      path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy-node.exe'),
      path.join(appData, 'Antigravity', 'bin', 'agy-node.exe')
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
    candidates.push(
      path.join(xdgData, 'antigravity', 'bin', 'agy-node'),
      path.join(os.homedir(), '.antigravity', 'bin', 'agy-node')
    );
  }
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

if (typeof globalThis.WebSocket !== 'function') {
  const agyNode = findAgyNodeBinary();
  if (!agyNode || process.env.__MY_TOKEN_PILL_REEXEC === '1') {
    console.error(
      `[agy-X] Node ${process.version} does not expose global WebSocket. Please run with Node 22+ or Antigravity's built-in agy-node.`
    );
    process.exit(1);
  }
  const child = spawn(agyNode, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, __MY_TOKEN_PILL_REEXEC: '1' },
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      try {
        child.kill(sig);
      } catch {}
    });
  }
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 0);
  });
  await new Promise(() => {});
}

const BINDING_NAME = '__myTokenPillQuery';
const POLL_TARGETS_MS = 4000;
const EMOJI_SCRIPT_PATH = path.join(__dirname, 'quota-emojis.js');
const EMOJI_SCRIPT = fs.existsSync(EMOJI_SCRIPT_PATH) ? fs.readFileSync(EMOJI_SCRIPT_PATH, 'utf8') : '';
const INJECT_SCRIPT = `${EMOJI_SCRIPT}\n${fs.readFileSync(path.join(__dirname, 'injected-ui.js'), 'utf8')}`;

function resolveDevToolsPortFile() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  if (process.platform === 'win32') {
    const appData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(appData, 'Antigravity', 'DevToolsActivePort');
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdgConfig, 'Antigravity', 'DevToolsActivePort');
}

function readActiveCdpPort() {
  const portFile = resolveDevToolsPortFile();
  if (!fs.existsSync(portFile)) {
    throw new Error(`DevToolsActivePort not found at ${portFile}. Ensure Antigravity started with --remote-debugging-port=0.`);
  }
  const firstLine = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]?.trim();
  const port = Number(firstLine);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid CDP port in ${portFile}: ${firstLine}`);
  }
  return port;
}

function isEligiblePageTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').toLowerCase();
  const title = String(target.title || '');
  if (!url) return false;
  if (
    url.startsWith('devtools://') ||
    url.startsWith('data:') ||
    url.startsWith('about:') ||
    url.startsWith('chrome:') ||
    url.startsWith('chrome-extension:') ||
    url.startsWith('plugin:')
  ) {
    return false;
  }
  if (/^(?:untitled|launchpad)$/i.test(title.trim()) || /\/launchpad(?:\.html)?(?:[?#]|$)/i.test(url)) {
    return false;
  }
  if (url.startsWith('vscode-file://') || url.startsWith('app://') || url.startsWith('file://')) {
    return /workbench|antigravity/i.test(url) || /\bantigravity\b/i.test(title);
  }
  return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url) && /\bantigravity\b/i.test(title);
}

function formatDurationShort(raw) {
  const s = String(raw || '').trim();
  const m = /^(\d+(?:\.\d+)?)s$/i.exec(s);
  if (!m) return s;
  const val = Number(m[1]);
  return Number.isFinite(val) ? `${val.toFixed(2)}s` : s;
}

/**
 * Official API token pricing in USD per 1M tokens (checked 2026-12-04).
 */
const MODEL_PRICING_TABLE = [
  {
    family: 'Gemini 4 Carbon / Argon',
    match: /(?:gemini[-_\s]*4[-_\s]*(?:carbon|argon)|orchestrator\s*\((?:carbon|argon)\)|MODEL_PLACEHOLDER_M(?:427|437|438|667|681))/i,
    input: 4.0,
    cacheRead: 0.2,
    cacheWrite: 5.0,
    output: 20.0,
  },
  {
    family: 'Gemini 4 Neon',
    match: /(?:gemini[-_\s]*4[-_\s]*neon|orchestrator\s*\(neon\)|MODEL_PLACEHOLDER_M(?:532|533|534|535|537))/i,
    input: 3.0,
    cacheRead: 0.15,
    cacheWrite: 3.75,
    output: 15.0,
  },
  {
    family: 'Gemini 4 Hydrogen',
    match: /(?:gemini[-_\s]*4[-_\s]*hydrogen|MODEL_PLACEHOLDER_M(?:525|526|527|528|530))/i,
    input: 1.5,
    cacheRead: 0.075,
    cacheWrite: 1.875,
    output: 7.5,
  },
  {
    family: 'Claude Opus 5.5',
    match: /(?:claude[-_\s]*opus[-_\s]*5\.?5|MODEL_PLACEHOLDER_M(?:400|401|402))/i,
    input: 4.0,
    cacheRead: 0.2,
    cacheWrite: 5.0,
    output: 20.0,
  },
  {
    family: 'Claude Sonnet 5.5',
    match: /(?:claude[-_\s]*sonnet[-_\s]*5\.?5|MODEL_PLACEHOLDER_M(?:403|404|405))/i,
    input: 2.0,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    output: 10.0,
  },
  {
    family: 'Claude Haiku 5.5',
    match: /claude[-_\s]*haiku[-_\s]*5\.?5/i,
    resolveTier: (ctx) =>
      ctx > 100000
        ? { input: 0.5, cacheRead: 0.05, cacheWrite: 0.625, output: 2.5 }
        : { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 },
  },
  {
    family: 'Gemini 3.8 Flash',
    match: /gemini[-_\s]*3\.?8[-_\s]*flash/i,
    input: 0.75,
    cacheRead: 0.075,
    cacheWrite: 0.9375,
    output: 3.75,
  },
  {
    family: 'Gemini 3.1 Pro',
    match: /gemini[-_\s]*3\.?1[-_\s]*pro/i,
    resolveTier: (ctx) =>
      ctx > 200000
        ? { input: 4.0, cacheRead: 0.4, cacheWrite: 5.0, output: 18.0 }
        : { input: 2.0, cacheRead: 0.2, cacheWrite: 2.5, output: 12.0 },
  },
];

function resolveModelPricing(modelName, rawModel) {
  const key = `${modelName || ''} ${rawModel || ''}`.trim();
  if (!key) return null;
  return MODEL_PRICING_TABLE.find((entry) => entry.match.test(key)) || null;
}

function calcCallCost(pricing, u) {
  if (!pricing) return null;
  const ctx = u.inp + u.cRead + u.cWrite;
  const rates = typeof pricing.resolveTier === 'function' ? pricing.resolveTier(ctx) : pricing;
  const inputCost = (u.inp / 1e6) * rates.input;
  const cacheReadCost = (u.cRead / 1e6) * rates.cacheRead;
  const cacheWriteCost = (u.cWrite / 1e6) * rates.cacheWrite;
  const outputCost = (u.out / 1e6) * rates.output;
  const cacheSaved = Math.max(0, (u.cRead / 1e6) * (rates.input - rates.cacheRead));
  return {
    family: pricing.family,
    rates: {
      input: rates.input,
      cacheRead: rates.cacheRead,
      cacheWrite: rates.cacheWrite,
      output: rates.output,
    },
    inputCost,
    cacheReadCost,
    cacheWriteCost,
    outputCost,
    totalCost: inputCost + cacheReadCost + cacheWriteCost + outputCost,
    cacheSaved,
  };
}

function createEmptyBucket() {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    thinkingOutputTokens: 0,
    responseOutputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    cacheHitRate: 0,
    inputCostUsd: 0,
    outputCostUsd: 0,
    cacheReadCostUsd: 0,
    cacheWriteCostUsd: 0,
    costUsd: 0,
    cacheSavedUsd: 0,
    pricedCalls: 0,
    unpricedCalls: 0,
  };
}

function addUsageToBucket(bucket, u, cost) {
  bucket.calls += 1;
  bucket.inputTokens += u.inp;
  bucket.outputTokens += u.out;
  bucket.thinkingOutputTokens += u.think;
  bucket.responseOutputTokens += u.resp;
  bucket.cacheReadTokens += u.cRead;
  bucket.cacheWriteTokens += u.cWrite;
  if (cost) {
    bucket.pricedCalls += 1;
    bucket.inputCostUsd += cost.inputCost;
    bucket.outputCostUsd += cost.outputCost;
    bucket.cacheReadCostUsd += cost.cacheReadCost;
    bucket.cacheWriteCostUsd += cost.cacheWriteCost;
    bucket.costUsd += cost.totalCost;
    bucket.cacheSavedUsd += cost.cacheSaved;
  } else {
    bucket.unpricedCalls += 1;
  }
}

function finalizeBucket(bucket) {
  bucket.totalTokens =
    bucket.inputTokens + bucket.outputTokens + bucket.cacheReadTokens + bucket.cacheWriteTokens;
  const totalInput = bucket.inputTokens + bucket.cacheReadTokens + bucket.cacheWriteTokens;
  bucket.cacheHitRate = totalInput > 0 ? bucket.cacheReadTokens / totalInput : 0;
  return bucket;
}

/**
 * Build context breakdown from official chatStartMetadata.contextWindowMetadata when available,
 * falling back to promptSections character estimates otherwise.
 */
function buildContextBreakdown(chatModel, latestContextTokens) {
  const cwMeta = chatModel?.chatStartMetadata?.contextWindowMetadata;
  const maxContextTokens = Number(cwMeta?.maxContextTokens) > 0 ? Number(cwMeta.maxContextTokens) : null;
  const groups = Array.isArray(cwMeta?.tokenBreakdown?.groups) ? cwMeta.tokenBreakdown.groups : null;

  if (groups && groups.length > 0) {
    const byType = new Map();
    for (const g of groups) {
      const t = String(g?.type || '');
      const n = Number(g?.numTokens) || 0;
      byType.set(t, (byType.get(t) || 0) + n);
    }

    const historyTok = byType.get('TOKEN_TYPE_CHAT_MESSAGES') || 0;
    const sysAndRulesTok =
      (byType.get('TOKEN_TYPE_SYSTEM_PROMPT') || 0) + (byType.get('TOKEN_TYPE_RULES') || 0);
    const skillsAndPluginsTok =
      (byType.get('TOKEN_TYPE_SKILLS') || 0) + (byType.get('TOKEN_TYPE_PLUGINS') || 0);
    const toolsAndAgentsTok =
      (byType.get('TOKEN_TYPE_TOOLS') || 0) +
      (byType.get('TOKEN_TYPE_SUBAGENTS') || 0) +
      (byType.get('TOKEN_TYPE_MCP_TOOLS') || 0);

    const breakdownTotal = historyTok + sysAndRulesTok + skillsAndPluginsTok + toolsAndAgentsTok;
    const exactUsed =
      Number(cwMeta?.estimatedTokensUsed) > 0
        ? Number(cwMeta.estimatedTokensUsed)
        : Number(latestContextTokens) || breakdownTotal;
    const denom = breakdownTotal > 0 ? breakdownTotal : exactUsed;

    const toolsCount = Array.isArray(chatModel?.tools) ? chatModel.tools.length : 0;
    const items = [
      { key: 'history', label: '对话与工具历史', color: '#3b82f6', tokens: historyTok },
      { key: 'system', label: '系统指令 & Rules', color: '#8b5cf6', tokens: sysAndRulesTok },
      { key: 'skills', label: 'Skills & Plugins', color: '#06b6d4', tokens: skillsAndPluginsTok },
      {
        key: 'tools',
        label: toolsCount > 0 ? `工具(${toolsCount}) & 子代理` : '工具 & 子代理',
        color: '#f59e0b',
        tokens: toolsAndAgentsTok,
      },
    ].map((item) => ({
      ...item,
      ratio: denom > 0 ? item.tokens / denom : 0,
    }));

    return {
      source: 'exact',
      totalContextTokens: exactUsed,
      maxContextTokens,
      items,
    };
  }

  // Fallback: estimate from promptSections + tools JSON
  const charBuckets = { systemAndRules: 0, skillsAndPlugins: 0, toolsAndAgents: 0 };
  const sections = Array.isArray(chatModel?.promptSections) ? chatModel.promptSections : [];
  for (const sec of sections) {
    const len = typeof sec?.content === 'string' ? sec.content.length : 0;
    if (len <= 0) continue;
    const type = String(sec?.tokenType || '');
    if (type === 'TOKEN_TYPE_SKILLS' || type === 'TOKEN_TYPE_PLUGINS') {
      charBuckets.skillsAndPlugins += len;
    } else if (type === 'TOKEN_TYPE_SUBAGENTS' || type === 'TOKEN_TYPE_MCP_TOOLS') {
      charBuckets.toolsAndAgents += len;
    } else {
      charBuckets.systemAndRules += len;
    }
  }

  let toolsCount = 0;
  if (Array.isArray(chatModel?.tools)) {
    toolsCount = chatModel.tools.length;
    try {
      charBuckets.toolsAndAgents += JSON.stringify(chatModel.tools).length;
    } catch {}
  }

  const charsToTokens = (c) => (c > 0 ? Math.round(c / 3.8) : 0);
  let sysTok = charsToTokens(charBuckets.systemAndRules);
  let skillTok = charsToTokens(charBuckets.skillsAndPlugins);
  let toolTok = charsToTokens(charBuckets.toolsAndAgents);

  const ctxTotal = Math.max(0, Number(latestContextTokens) || 0);
  const staticEst = sysTok + skillTok + toolTok;
  if (ctxTotal > 0 && staticEst > ctxTotal) {
    const scale = ctxTotal / staticEst;
    sysTok = Math.round(sysTok * scale);
    skillTok = Math.round(skillTok * scale);
    toolTok = Math.max(0, ctxTotal - sysTok - skillTok);
  }

  const historyTok = Math.max(0, ctxTotal - (sysTok + skillTok + toolTok));
  const denom = ctxTotal > 0 ? ctxTotal : sysTok + skillTok + toolTok;

  const items = [
    { key: 'history', label: '对话与工具历史', color: '#3b82f6', tokens: historyTok },
    { key: 'system', label: '系统指令 & Rules', color: '#8b5cf6', tokens: sysTok },
    { key: 'skills', label: 'Skills & Plugins', color: '#06b6d4', tokens: skillTok },
    {
      key: 'tools',
      label: toolsCount > 0 ? `工具(${toolsCount}) & 子代理` : '工具 & 子代理',
      color: '#f59e0b',
      tokens: toolTok,
    },
  ].map((item) => ({
    ...item,
    ratio: denom > 0 ? item.tokens / denom : 0,
  }));

  return {
    source: 'estimated',
    totalContextTokens: denom,
    maxContextTokens,
    items,
  };
}

async function fetchConversationTitle(lsAddress, csrfToken, cascadeId) {
  try {
    const res = await fetch(
      `http://${lsAddress}/exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrfToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(2500),
      }
    );
    if (!res.ok) return '';
    const data = await res.json();
    const summary = data?.trajectorySummaries?.[cascadeId]?.summary;
    return typeof summary === 'string' ? summary.trim() : '';
  } catch {
    return '';
  }
}

const QUOTA_CACHE_TTL_MS = 15000;
let quotaCache = { data: null, fetchedAt: 0 };

function parseQuotaBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const frac = Number(bucket.remainingFraction);
  return {
    bucketId: String(bucket.bucketId || ''),
    displayName: String(bucket.displayName || ''),
    description: String(bucket.description || ''),
    window: String(bucket.window || ''),
    remainingFraction: Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : null,
    resetTime: typeof bucket.resetTime === 'string' ? bucket.resetTime : '',
  };
}

function normalizeQuotaGroup(group, key, defaultTitle) {
  if (!group || typeof group !== 'object') return null;
  const buckets = Array.isArray(group.buckets) ? group.buckets : [];
  const b5h = buckets.find((b) => String(b?.window || '').toLowerCase() === '5h' || /5h/i.test(String(b?.bucketId || '')));
  const bWeekly = buckets.find(
    (b) => String(b?.window || '').toLowerCase() === 'weekly' || /weekly/i.test(String(b?.bucketId || ''))
  );
  return {
    key,
    title: defaultTitle,
    displayName: String(group.displayName || defaultTitle),
    description: String(group.description || ''),
    fiveHour: parseQuotaBucket(b5h),
    weekly: parseQuotaBucket(bWeekly),
  };
}

async function fetchQuotaSummary(lsAddress, csrfToken, force = false) {
  const now = Date.now();
  if (!force && quotaCache.data && now - quotaCache.fetchedAt < QUOTA_CACHE_TTL_MS) {
    return quotaCache.data;
  }
  try {
    const res = await fetch(
      `http://${lsAddress}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrfToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(3000),
      }
    );
    if (res.ok) {
      const data = await res.json();
      const groups = Array.isArray(data?.response?.groups) ? data.response.groups : [];
      const geminiRaw = groups.find(
        (g) =>
          /gemini/i.test(String(g?.displayName || '')) ||
          (Array.isArray(g?.buckets) && g.buckets.some((b) => /gemini/i.test(String(b?.bucketId || ''))))
      );
      const claudeRaw = groups.find(
        (g) =>
          /claude|3p|gpt|anthropic/i.test(String(g?.displayName || '')) ||
          (Array.isArray(g?.buckets) && g.buckets.some((b) => /3p|claude/i.test(String(b?.bucketId || ''))))
      );
      const summary = {
        fetchedAt: now,
        source: 'RetrieveUserQuotaSummary',
        note: String(data?.response?.description || ''),
        gemini: normalizeQuotaGroup(geminiRaw, 'gemini', 'Gemini 模型限额'),
        claude: normalizeQuotaGroup(claudeRaw, 'claude', 'Claude 模型限额'),
      };
      if (summary.gemini || summary.claude) {
        quotaCache = { data: summary, fetchedAt: now };
        return summary;
      }
    }
  } catch {}

  // Fallback to GetUserStatus (5h window only)
  try {
    const res = await fetch(
      `http://${lsAddress}/exa.language_server_pb.LanguageServerService/GetUserStatus`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrfToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(3000),
      }
    );
    if (!res.ok) return quotaCache.data;
    const data = await res.json();
    const configs = data?.userStatus?.cascadeModelConfigData?.clientModelConfigs || [];
    const pickFallback = (regex, key, title) => {
      const m = configs.find((c) => regex.test(String(c?.label || c?.modelId || '')) && c?.quotaInfo);
      if (!m?.quotaInfo) return null;
      const frac = Number(m.quotaInfo.remainingFraction);
      return {
        key,
        title,
        displayName: title,
        description: '',
        fiveHour: {
          bucketId: `${key}-5h`,
          displayName: 'Five Hour Limit Remaining',
          description: '',
          window: '5h',
          remainingFraction: Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : null,
          resetTime: String(m.quotaInfo.resetTime || ''),
        },
        weekly: null,
      };
    };
    const summary = {
      fetchedAt: now,
      source: 'GetUserStatus',
      note: '',
      gemini: pickFallback(/gemini/i, 'gemini', 'Gemini 模型限额'),
      claude: pickFallback(/claude/i, 'claude', 'Claude 模型限额'),
    };
    if (summary.gemini || summary.claude) {
      quotaCache = { data: summary, fetchedAt: now };
      return summary;
    }
  } catch {}

  return quotaCache.data;
}

async function fetchConversationTokens(cascadeId, { forceQuota = false } = {}) {
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddress || !csrfToken) {
    throw new Error('Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN environment variables.');
  }

  const titlePromise = fetchConversationTitle(lsAddress, csrfToken, cascadeId);
  const fxPromise = fetchUsdToCnyRate();
  const quotaPromise = fetchQuotaSummary(lsAddress, csrfToken, forceQuota);

  let offset = 0;
  let totalSteps = 0;
  const totalBucket = createEmptyBucket();

  // Retain every turn in order (grouped by executionId)
  const turnMap = new Map();

  // Track all models used across this conversation
  const modelMap = new Map();

  let latestContextTokens = 0;
  let latestModel = '';
  let latestPricing = null;
  let latestTtft = '';
  let latestChatModel = null;

  while (true) {
    const res = await fetch(
      `http://${lsAddress}/exa.language_server_pb.LanguageServerService/GetCascadeTrajectoryGeneratorMetadata`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrfToken,
        },
        body: JSON.stringify({
          cascadeId,
          generatorMetadataOffset: offset,
          includeMessages: false,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`LanguageServer RPC failed (${res.status}): ${text.slice(0, 160)}`);
    }

    const data = await res.json();
    const list = data?.generatorMetadata || data?.generatorMetadatas || [];
    if (data?.numTotalSteps != null) {
      totalSteps = Math.max(totalSteps, Number(data.numTotalSteps) || 0);
    }
    if (!Array.isArray(list) || list.length === 0) break;

    for (const gm of list) {
      const val = gm?.metadata?.value || gm?.chatModel;
      const usage = val?.usage || val?.retryInfos?.[val.retryInfos.length - 1]?.usage || gm?.usage;
      if (!usage) continue;

      const u = {
        inp: Number(usage.inputTokens) || 0,
        out: Number(usage.outputTokens) || 0,
        think: Number(usage.thinkingOutputTokens) || 0,
        resp: Number(usage.responseOutputTokens) || 0,
        cRead: Number(usage.cacheReadTokens) || 0,
        cWrite: Number(usage.cacheWriteTokens) || 0,
      };
      if (u.inp + u.out + u.cRead + u.cWrite <= 0) continue;

      const modelName = String(val?.modelDisplayName || usage?.model || 'Unknown Model');
      const pricingRule = resolveModelPricing(val?.modelDisplayName, usage?.model || val?.model);
      const callCost = calcCallCost(pricingRule, u);

      addUsageToBucket(totalBucket, u, callCost);

      const turnKey = gm?.executionId ? String(gm.executionId) : `call_${totalBucket.calls}`;
      let turnEntry = turnMap.get(turnKey);
      if (!turnEntry) {
        turnEntry = {
          executionId: turnKey,
          model: modelName,
          ttft: '',
          ...createEmptyBucket(),
        };
        turnMap.set(turnKey, turnEntry);
      }
      addUsageToBucket(turnEntry, u, callCost);
      turnEntry.model = modelName;
      if (val?.timeToFirstToken) {
        const formattedTtft = formatDurationShort(val.timeToFirstToken);
        turnEntry.ttft = formattedTtft;
        latestTtft = formattedTtft;
      }

      let mEntry = modelMap.get(modelName);
      if (!mEntry) {
        mEntry = { name: modelName, pricing: callCost ? { family: callCost.family, ...callCost.rates } : null, ...createEmptyBucket() };
        modelMap.set(modelName, mEntry);
      } else if (callCost) {
        mEntry.pricing = { family: callCost.family, ...callCost.rates };
      }
      addUsageToBucket(mEntry, u, callCost);

      latestContextTokens = u.inp + u.cRead + u.cWrite;
      latestModel = modelName;
      if (callCost) latestPricing = { family: callCost.family, ...callCost.rates };
      if (gm?.chatModel) latestChatModel = gm.chatModel;
    }

    offset += list.length;
    const totalGm = data?.numTotalGeneratorMetadata != null ? Number(data.numTotalGeneratorMetadata) : null;
    if (totalGm !== null && offset >= totalGm) break;
  }

  finalizeBucket(totalBucket);
  const turns = [...turnMap.values()]
    .filter((t) => t.calls > 0)
    .map((t, idx) => ({
      turnIndex: idx + 1,
      ...finalizeBucket(t),
    }));
  const lastTurn =
    turns.length > 0
      ? turns[turns.length - 1]
      : { executionId: '', turnIndex: 0, model: '', ttft: '', ...createEmptyBucket() };

  const modelsUsed = [...modelMap.values()]
    .map((m) => ({
      ...finalizeBucket(m),
      isLatest: m.name === latestModel,
    }))
    .sort((a, b) => (a.isLatest === b.isLatest ? b.totalTokens - a.totalTokens : a.isLatest ? -1 : 1));

  const contextBreakdown = buildContextBreakdown(latestChatModel, latestContextTokens);
  const maxContextTokens = contextBreakdown.maxContextTokens || 512000;
  const effectiveContextTokens = latestContextTokens || contextBreakdown.totalContextTokens || 0;
  const usedRatio = maxContextTokens > 0 ? effectiveContextTokens / maxContextTokens : 0;
  const remainingTokens = Math.max(0, maxContextTokens - effectiveContextTokens);
  const remainingRatio = Math.max(0, 1 - usedRatio);

  const [conversationTitle, exchangeRate, quotaSummary] = await Promise.all([
    titlePromise,
    fxPromise,
    quotaPromise,
  ]);

  const result = {
    cascadeId,
    conversationTitle,
    exchangeRate,
    quotaSummary,
    totalSteps,
    ...totalBucket,
    turns,
    lastTurn,
    modelsUsed,
    latestContextTokens: effectiveContextTokens,
    maxContextTokens,
    maxContextIsFallback: !contextBreakdown.maxContextTokens,
    usedRatio,
    remainingTokens,
    remainingRatio,
    latestModel,
    latestPricing,
    latestTtft,
    contextBreakdown,
  };

  persistConversationHistory(result);
  return result;
}

class CdpClient {
  constructor(wsUrl, title) {
    this.wsUrl = wsUrl;
    this.title = title;
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onErr = (err) => {
        cleanup();
        reject(err?.error || new Error('WebSocket connect failed'));
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onErr);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onErr);

      this.ws.addEventListener('message', (evt) => {
        let msg;
        try {
          msg = JSON.parse(String(evt.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
          else res(msg.result);
        } else if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === BINDING_NAME) {
          void this.handleBindingCall(msg.params.payload);
        }
      });

      this.ws.addEventListener('close', () => {
        this.closed = true;
        for (const { rej } of this.pending.values()) rej(new Error('CDP closed'));
        this.pending.clear();
      });
    });
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('CDP closed'));
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async handleBindingCall(rawPayload) {
    let req;
    try {
      req = JSON.parse(rawPayload);
    } catch {
      return;
    }
    const { id, cascadeId, action, force } = req || {};
    let response;
    try {
      if (action === 'quota' || !cascadeId) {
        const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
        const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
        const quotaSummary = lsAddress && csrfToken ? await fetchQuotaSummary(lsAddress, csrfToken, !!force) : null;
        response = { ok: true, data: { quotaSummary } };
      } else {
        const data = await fetchConversationTokens(cascadeId, { forceQuota: !!force });
        response = { ok: true, data };
      }
    } catch (err) {
      response = { ok: false, error: err?.message || String(err) };
    }
    try {
      await this.send('Runtime.evaluate', {
        expression: `window.__myTokenPillResolve?.(${JSON.stringify(id)}, ${JSON.stringify(response)})`,
      });
    } catch {}
  }

  async attachAndInject() {
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    await this.send('Runtime.addBinding', { name: BINDING_NAME });
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT_SCRIPT });
    await this.send('Runtime.evaluate', { expression: INJECT_SCRIPT });
  }

  async cleanupAndClose() {
    if (this.closed) return;
    try {
      await this.send('Runtime.evaluate', { expression: 'window.__myTokenPillCleanup?.()' });
    } catch {}
    try {
      this.ws.close();
    } catch {}
  }
}

const clients = new Map();

async function scanAndAttach() {
  let port;
  try {
    port = readActiveCdpPort();
  } catch (err) {
    console.error(`[agy-X] ${err.message}`);
    return;
  }

  let targets = [];
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
    targets = await res.json();
  } catch (err) {
    console.error(`[agy-X] Failed to list CDP targets on port ${port}: ${err.message}`);
    return;
  }

  for (const t of targets) {
    if (!isEligiblePageTarget(t)) continue;
    const existing = clients.get(t.id);
    if (existing && !existing.closed) continue;

    const client = new CdpClient(t.webSocketDebuggerUrl, t.title);
    try {
      await client.connect();
      await client.attachAndInject();
      clients.set(t.id, client);
      console.log(`[agy-X] Attached: ${t.title}`);
    } catch (err) {
      console.error(`[agy-X] Attach failed (${t.title}): ${err.message}`);
    }
  }
}

async function shutdown() {
  console.log('[agy-X] Cleaning up injected UI and exiting...');
  await Promise.all([...clients.values()].map((c) => c.cleanupAndClose()));
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('[agy-X] Starting local daemon...');
await scanAndAttach();
setInterval(() => void scanAndAttach(), POLL_TARGETS_MS);
