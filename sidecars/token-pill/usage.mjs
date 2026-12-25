// Adapted from agy-X 61edba4, MIT, copyright 2026 hongru303. See LICENSE.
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

const QUOTA_CACHE_TTL_MS = 15000;
let quotaCache = { data: null, fetchedAt: 0 };

function parseQuotaBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const frac = Number(bucket.remainingFraction ?? NaN);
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
        method: 'POST', redirect: 'error',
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
        method: 'POST', redirect: 'error',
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
      const frac = Number(m.quotaInfo.remainingFraction ?? NaN);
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


const count = x => Number.isFinite(Number(x)) ? Math.max(0,Number(x)) : 0;
function bucket() {return {input:0,cached:0,output:0,reasoning:0,total:0}}
function add(u,v) {for(const k in u)u[k]+=v[k]}

export function aggregate(rows) {
  const turns=new Map(),models=Object.create(null),total=bucket();
  let calls=0,model='',used,latest;
  for(const gm of rows) {
    const info=gm?.metadata?.value || gm?.chatModel;
    const raw=info?.usage || info?.retryInfos?.at(-1)?.usage || gm?.usage;
    if(!raw)continue;
    const cached=count(raw.cacheReadTokens),input=count(raw.inputTokens)+cached+count(raw.cacheWriteTokens);
    const reasoning=count(raw.thinkingOutputTokens),output=count(raw.outputTokens);
    const u={input,cached,output,reasoning,total:input+output};
    if(!u.total)continue;
    add(total,u);
    calls++;
    model=String(info?.modelDisplayName || info?.model || raw.model || '未标明模型');
    const id=String(gm?.executionId || 'request-'+calls);
    if(!turns.has(id))turns.set(id,{id,model,calls:0,usage:bucket()});
    const t=turns.get(id);
    add(t.usage,u); t.calls++; t.model=model;
    if(t.ttft==null && /^[0-9.]+s$/.test(info?.timeToFirstToken))t.ttft=Math.round(parseFloat(info.timeToFirstToken)*1000);
    const m=models[model] ||= {tokens:0,calls:0};
    m.tokens+=u.total;m.calls++;
    latest=gm.chatModel || info;used=input;
  }
  const contextBreakdown=latest && buildContextBreakdown(latest,used);
  const limit=contextBreakdown?.maxContextTokens || null;
  return {total:calls?total:null,calls,model,models,used:contextBreakdown?.totalContextTokens||used,limit,
    contextBreakdown,turns:[...turns.values()]};
}

export async function readAgy({id,force}) {
  const addr=process.env.ANTIGRAVITY_LS_ADDRESS,token=process.env.ANTIGRAVITY_CSRF_TOKEN;
  if(!token||!/^(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/.test(addr||''))throw new Error('Local Antigravity runtime unavailable');
  const quotas=fetchQuotaSummary(addr,token,force);
  if(!/^[\da-f-]{8,80}$/i.test(id))return {message:'进入对话后显示用量',quotaSummary:await quotas};
  const rows=[];
  for(let page=0;page<250;page++) {
    const res=await fetch('http://'+addr+'/exa.language_server_pb.LanguageServerService/GetCascadeTrajectoryGeneratorMetadata',{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json','x-codeium-csrf-token':token},
      body:JSON.stringify({cascadeId:id,generatorMetadataOffset:rows.length,includeMessages:false}),
      signal:AbortSignal.timeout(7000)
    });
    if(!res.ok)throw new Error('Usage unavailable');
    const data=await res.json();
    const batch=data.generatorMetadata||data.generatorMetadatas;
    if(!Array.isArray(batch)||!batch.length)break;
    rows.push(...batch);
    if(data.numTotalGeneratorMetadata!=null&&rows.length>=Number(data.numTotalGeneratorMetadata))break;
    if(page===249)throw new Error('Incomplete usage');
  }
  return {...aggregate(rows),id,name:'Antigravity · '+id.slice(-8),quotaSummary:await quotas};
}
