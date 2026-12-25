// Both hosts use the same view model. Input includes cache and output includes reasoning.
const bounded = n => Math.max(0, Math.min(1, n));
export function quota(label, windows, now = Date.now()) {
  const live = windows.filter(w => w && Number.isFinite(w.left) && (!w.reset || w.reset > now));
  const buckets = live.map(w => ({...w, left:bounded(w.left)}));
  if (!buckets.length) return null;
  const left = Math.min(...buckets.map(w => w.left));
  return {label, buckets, left, level:Math.min(9, Math.floor((1-left)*10 + 1e-8))};
}
export function fromCodex(snapshot, now = Date.now()) {
  const d = snapshot.report || {};
  const latest = d.last;
  const groups = [quota('Codex', (d.quotas || []).map(q => ({
    minutes:q.minutes, left:(100-q.usedPercent)/100, reset:q.reset ? q.reset*1000 : null
  })), now)].filter(Boolean);
  const parts = latest ? [
    ['缓存',latest.cached],['新增输入',Math.max(0,latest.input-latest.cached)],['输出',latest.output]
  ] : [];
  return {id:snapshot.id, name:snapshot.name, message:snapshot.message, source:snapshot.source,
    recent:snapshot.recent, total:d.total, turns:d.turns || [], calls:d.calls, model:d.model, partial:d.partial,
    cost:d.cost, rateDate:d.rateDate, models:d.models, compactions:d.compactions, groups, used:latest?.total, limit:d.limit,
    parts, basis:'最近一次请求', updated:d.updated};
}
export function fromAgy(d, now = Date.now()) {
  function window(q,minutes) {
    return q && {minutes, left:q.remainingFraction, reset:Date.parse(q.resetTime) || null};
  }
  const groups = ['gemini','claude'].map(key => {
    const g = d.quotaSummary?.[key];
    return g && quota(key === 'gemini' ? 'Gemini' : 'Claude',
      [window(g.fiveHour,300),window(g.weekly,10080)], now);
  }).filter(Boolean);
  const parts = (d.contextBreakdown?.items || []).map(x => [x.label, x.tokens]);
  return {...d, groups, parts, quotaSummary:undefined, contextBreakdown:undefined,
    basis:d.contextBreakdown?.source === 'exact' ? '上下文拆分' : '估算拆分'};
}
