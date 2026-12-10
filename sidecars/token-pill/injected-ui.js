(() => {
  'use strict';
  if (typeof window.__myTokenPillCleanup === 'function') {
    try {
      window.__myTokenPillCleanup();
    } catch {}
  }

  const BINDING_NAME = '__myTokenPillQuery';
  const HOST_ID = 'my-token-pill-host';
  const PENDING = new Map();
  const CACHE_TTL_MS = 2500;

  let reqSeq = 1;
  let observer = null;
  let docClickHandler = null;
  let currentHost = null;
  let cardOpen = false;
  let pinned = false;
  let adviceOpen = false;
  let hoverCloseTimer = null;
  let lastFetchAt = 0;
  let lastFetchCid = '';
  let inFlight = false;
  let compactBusy = false;

  const DEFAULT_FX_RATE = 6.6797;
  let lastData = null;
  let activeTurnIndex = -1;
  let turnListOpen = false;
  let currency = (() => {
    try {
      return localStorage.getItem('agy_x_currency') === 'USD' ? 'USD' : 'CNY';
    } catch {
      return 'CNY';
    }
  })();

  const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');
  const fmtShort = (n) => {
    const v = Number(n || 0);
    if (v >= 1e6) return (v / 1e6).toFixed(2).replace(/\.00$/, '') + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(v));
  };
  const getFxRate = (d) => {
    const r = Number(d?.exchangeRate?.rate);
    return Number.isFinite(r) && r > 0 ? r : DEFAULT_FX_RATE;
  };
  const fmtMoney = (usd, fxRate = DEFAULT_FX_RATE) => {
    const u = Number(usd || 0);
    if (currency === 'CNY') {
      const cny = u * fxRate;
      if (!Number.isFinite(cny) || cny <= 0) return '¥0.00';
      if (cny < 0.01) return '¥' + cny.toFixed(4);
      if (cny < 0.1) return '¥' + cny.toFixed(3);
      return '¥' + cny.toFixed(2);
    }
    if (!Number.isFinite(u) || u <= 0) return '$0.00';
    if (u < 0.01) return '$' + u.toFixed(4);
    if (u < 1) return '$' + u.toFixed(3);
    return '$' + u.toFixed(2);
  };
  const fmtRate = (usdRate, fxRate = DEFAULT_FX_RATE) => {
    const val = Number(usdRate || 0) * (currency === 'CNY' ? fxRate : 1);
    const sym = currency === 'CNY' ? '¥' : '$';
    if (val >= 1) return sym + Number(val.toFixed(2));
    return sym + Number(val.toFixed(4));
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function isLightTheme() {
    const htmlTheme = document.documentElement.getAttribute('data-ag-cs-theme');
    if (htmlTheme === 'light') return true;
    if (htmlTheme === 'dark') return false;
    const cls = (document.body?.className || '') + ' ' + (document.documentElement.className || '');
    return /\b(?:theme-light|light-theme|light)\b/i.test(cls);
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findCascadeId(anchor) {
    const ownEl = anchor?.closest?.('[data-cascade-id]');
    const ownId = ownEl?.getAttribute?.('data-cascade-id')?.trim();
    if (ownId && /^[0-9a-f-]{8,}$/i.test(ownId)) return ownId;

    const m = String(window.location?.pathname || '').match(/\/c\/([0-9a-f-]{8,})/i);
    if (m) return m[1];

    const convScope = anchor?.closest?.('[data-testid="conversation-view"], main, [role="main"]');
    if (convScope) {
      for (const el of convScope.querySelectorAll('[data-cascade-id]')) {
        if (el.closest('nav, aside, [data-testid*="sidebar"]')) continue;
        if (!isElementVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 120) continue;
        const id = el.getAttribute('data-cascade-id')?.trim();
        if (id && /^[0-9a-f-]{8,}$/i.test(id)) return id;
      }
    }
    return '';
  }

  function findConversationTitle(cid) {
    if (cid) {
      for (const el of document.querySelectorAll('[data-cascade-id]')) {
        if (el.getAttribute('data-cascade-id')?.trim() !== cid) continue;
        if (el.closest('main, [role="main"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.height <= 0 || r.height >= 120) continue;
        const txt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt) return txt;
      }
    }
    const docTitle = String(document.title || '').trim();
    const parts = docTitle.split(/\s+-\s+/);
    if (parts.length >= 2 && /antigravity/i.test(parts[parts.length - 1])) {
      return parts.slice(0, -2).join(' - ') || parts[0];
    }
    return '';
  }

  function findMountTarget() {
    // 1. Prefer the visible .agy-composer-footer inside the active composer input box
    const primaryFooters = document.querySelectorAll(
      '[data-testid="agent-input-box"] .agy-composer-footer, .agy-composer-footer'
    );
    for (const footer of primaryFooters) {
      if (isElementVisible(footer)) return footer;
    }

    // 2. Fallback to bottom toolbar inside agent-input-box, then global toolbar
    const fallbackToolbars = document.querySelectorAll(
      '[data-testid="agent-input-box"] [data-testid="input-box-bottom-toolbar"], [data-testid="input-box-bottom-toolbar"]'
    );
    for (const tb of fallbackToolbars) {
      if (isElementVisible(tb)) return tb;
    }
    return null;
  }

  window.__myTokenPillResolve = (reqId, payload) => {
    const entry = PENDING.get(reqId);
    if (!entry) return;
    PENDING.delete(reqId);
    if (payload && payload.ok) entry.resolve(payload.data);
    else entry.reject(new Error(payload?.error || 'Query failed'));
  };

  function queryTokens(cascadeId) {
    return new Promise((resolve, reject) => {
      if (typeof window[BINDING_NAME] !== 'function') {
        reject(new Error(`CDP binding ${BINDING_NAME} is not attached.`));
        return;
      }
      const id = reqSeq++;
      PENDING.set(id, { resolve, reject });
      setTimeout(() => {
        if (PENDING.has(id)) {
          PENDING.delete(id);
          reject(new Error('Query timeout'));
        }
      }, 9000);
      window[BINDING_NAME](JSON.stringify({ id, cascadeId }));
    });
  }

  /**
   * Programmatically insert and submit the native /compact slash command in the main composer.
   */
  async function triggerCompactCommand(anchor) {
    if (compactBusy) return { ok: false, message: '正在触发中...' };
    compactBusy = true;
    try {
      const conv = anchor?.closest?.('[data-testid="conversation-view"]') || document;
      const busyBtn = conv.querySelector(
        '[data-testid="input-cancel-button"], [data-testid="stop-button"], [data-testid="cancel-button"], [data-testid="stop-generation-button"]'
      );
      if (busyBtn) {
        return { ok: false, message: '当前回复尚未结束，请稍后再压缩' };
      }

      const box =
        anchor?.closest?.('[data-testid="agent-input-box"]') ||
        conv.querySelector('[data-testid="agent-input-box"]') ||
        document.querySelector('[data-testid="agent-input-box"]');
      const editor =
        box?.querySelector?.('[contenteditable="true"]') ||
        document.querySelector('[data-testid="agent-input-box"] [contenteditable="true"]');

      if (!editor) {
        return { ok: false, message: '未找到对话输入框' };
      }
      const curText = String(editor.textContent || '').trim();
      if (curText.length > 0 && curText.toLowerCase() !== '/compact') {
        return { ok: false, message: '输入框有草稿内容，请先清空后再点压缩' };
      }

      editor.focus();
      if (curText.length === 0) {
        document.execCommand?.('insertText', false, '/compact');
      }

      const SLASH_SEL =
        '[id^="typeahead-item-"][role="option"], [data-testid="slash-command-menu"] [role="option"], [role="listbox"] [role="option"]';
      let picked = false;
      for (let i = 0; i < 12; i++) {
        await sleep(50);
        const options = document.querySelectorAll(SLASH_SEL);
        for (const opt of options) {
          if (opt.getAttribute('aria-disabled') === 'true') continue;
          const lblNode = opt.querySelector('[data-testid="menu-option-label"]');
          const text = String((lblNode || opt).textContent || '').trim().toLowerCase();
          if (text === 'compact' || text === '/compact' || /^\/?compact(?:\s|$)/i.test(text)) {
            (lblNode || opt).click();
            picked = true;
            break;
          }
        }
        if (picked) break;
      }

      await sleep(70);
      const SEND_SEL = '[data-testid="input-send-button"], [data-testid="send-button"], button[type="submit"]';
      const scope = box || document;
      let sendBtn = null;
      for (const b of scope.querySelectorAll(SEND_SEL)) {
        if (!b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.hasAttribute('disabled')) {
          sendBtn = b;
          break;
        }
      }

      if (sendBtn) {
        sendBtn.click();
      } else {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          })
        );
      }

      return { ok: true, message: '已发送 /compact 压缩上下文' };
    } catch (err) {
      return { ok: false, message: String(err?.message || err) };
    } finally {
      compactBusy = false;
    }
  }

  function evaluateContextHealth(d) {
    const pct = (d.usedRatio || 0) * 100;
    const remPct = (d.remainingRatio || 0) * 100;
    const remShort = fmtShort(d.remainingTokens || 0);
    const hitPct = ((d.cacheHitRate || 0) * 100).toFixed(1);

    if (pct >= 78) {
      return {
        level: 'danger',
        badge: `建议重开新会话 (余 ${remPct.toFixed(1)}%)`,
        detail: `已占用 ${pct.toFixed(1)}%（剩余仅 ${remShort}），继续对话容易触发上下文自动截断或注意力下降；建议先压缩，或直接新开一个会话保持高质量。`,
      };
    }
    if (pct >= 55) {
      return {
        level: 'warn',
        badge: `可继续 · 建议压缩释放空间 (余 ${remPct.toFixed(1)}%)`,
        detail: `已占用 ${pct.toFixed(1)}%（剩余 ${remShort}，累计缓存命中 ${hitPct}%）。暂无需重开，可点击右侧「压缩上下文」打包早期历史以留出更多空间。`,
      };
    }
    return {
      level: 'ok',
      badge: `无需重开 · 上下文充裕 (余 ${remPct.toFixed(1)}%)`,
      detail: `当前仅占用 ${pct.toFixed(1)}%（剩余 ${remShort}，缓存命中 ${hitPct}%）。继续当前会话可复用已有缓存，性价比最高，暂无需重开或压缩。`,
    };
  }

  function createPillHost() {
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'display:inline-flex;align-items:center;position:relative;flex:0 0 auto;margin-right:6px;z-index:30;';
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        --tp-bg: rgba(16, 19, 27, 0.96);
        --tp-panel: rgba(255, 255, 255, 0.035);
        --tp-panel-accent: rgba(59, 130, 246, 0.08);
        --tp-border: rgba(148, 163, 184, 0.18);
        --tp-border-accent: rgba(59, 130, 246, 0.28);
        --tp-text: #eef2f7;
        --tp-muted: #94a3b8;
        --tp-accent: #60a5fa;
        --tp-btn-bg: rgba(148, 163, 184, 0.10);
        --tp-btn-hover: rgba(59, 130, 246, 0.16);
        --tp-shadow: 0 20px 48px rgba(0, 0, 0, 0.45);
        --tp-ok-bg: rgba(16, 185, 129, 0.12);
        --tp-ok-fg: #34d399;
        --tp-ok-bd: rgba(16, 185, 129, 0.28);
        --tp-warn-bg: rgba(245, 158, 11, 0.12);
        --tp-warn-fg: #fbbf24;
        --tp-warn-bd: rgba(245, 158, 11, 0.32);
        --tp-danger-bg: rgba(239, 68, 68, 0.14);
        --tp-danger-fg: #f87171;
        --tp-danger-bd: rgba(239, 68, 68, 0.34);
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 11px;
      }
      :host([data-light="1"]) {
        --tp-bg: rgba(252, 250, 245, 0.98);
        --tp-panel: rgba(15, 23, 42, 0.03);
        --tp-panel-accent: rgba(37, 99, 235, 0.055);
        --tp-border: rgba(15, 23, 42, 0.11);
        --tp-border-accent: rgba(37, 99, 235, 0.22);
        --tp-text: #1e293b;
        --tp-muted: #64748b;
        --tp-accent: #2563eb;
        --tp-btn-bg: rgba(15, 23, 42, 0.05);
        --tp-btn-hover: rgba(37, 99, 235, 0.11);
        --tp-shadow: 0 18px 44px rgba(15, 23, 42, 0.14);
        --tp-ok-bg: rgba(16, 185, 129, 0.10);
        --tp-ok-fg: #059669;
        --tp-ok-bd: rgba(16, 185, 129, 0.28);
        --tp-warn-bg: rgba(217, 119, 6, 0.10);
        --tp-warn-fg: #b45309;
        --tp-warn-bd: rgba(217, 119, 6, 0.30);
        --tp-danger-bg: rgba(220, 38, 38, 0.10);
        --tp-danger-fg: #dc2626;
        --tp-danger-bd: rgba(220, 38, 38, 0.28);
      }
      * { box-sizing: border-box; }
      .wrap { position: relative; display: inline-flex; align-items: center; }

      .btn {
        display: inline-flex; align-items: center; gap: 5px;
        height: 24px; padding: 0 10px; border-radius: 7px;
        border: 1px solid rgba(45, 212, 191, 0.30);
        background: linear-gradient(110deg, rgba(59, 130, 246, 0.18) 0%, rgba(20, 184, 166, 0.18) 52%, rgba(34, 197, 94, 0.20) 100%);
        color: var(--tp-text); font-size: 11px; font-weight: 500;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12);
        cursor: pointer; white-space: nowrap;
        transition: background 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
        font-variant-numeric: tabular-nums;
      }
      .btn:hover, .btn[data-open="1"] {
        background: linear-gradient(110deg, rgba(59, 130, 246, 0.28) 0%, rgba(20, 184, 166, 0.28) 52%, rgba(34, 197, 94, 0.30) 100%);
        border-color: rgba(45, 212, 191, 0.48);
        box-shadow: 0 2px 8px rgba(20, 184, 166, 0.22);
      }
      .btn[data-pinned="1"] {
        box-shadow: 0 0 0 1.5px rgba(45, 212, 191, 0.45), 0 2px 8px rgba(20, 184, 166, 0.22);
      }
      :host([data-light="1"]) .btn {
        border-color: rgba(45, 212, 191, 0.34);
        background: linear-gradient(110deg, #e0f2fe 0%, #d1fae5 100%);
        color: #0f172a;
        box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
      }
      :host([data-light="1"]) .btn:hover,
      :host([data-light="1"]) .btn[data-open="1"] {
        background: linear-gradient(110deg, #bae6fd 0%, #a7f3d0 100%);
        border-color: rgba(20, 184, 166, 0.50);
        box-shadow: 0 2px 8px rgba(20, 184, 166, 0.16);
      }
      :host([data-light="1"]) .btn[data-pinned="1"] {
        box-shadow: 0 0 0 1.5px rgba(20, 184, 166, 0.42), 0 2px 8px rgba(20, 184, 166, 0.16);
      }
      .dot {
        width: 6px; height: 6px; border-radius: 999px;
        background: linear-gradient(135deg, #3b82f6, #10b981);
        box-shadow: 0 0 5px rgba(20, 184, 166, 0.45);
        flex-shrink: 0;
      }

      .card {
        position: absolute; right: 0; bottom: calc(100% + 10px);
        width: min(620px, calc(100vw - 32px));
        padding: 14px 16px; border-radius: 14px;
        border: 1px solid var(--tp-border);
        background: var(--tp-bg); color: var(--tp-text);
        box-shadow: var(--tp-shadow);
        backdrop-filter: blur(18px);
        z-index: 9999;
      }
      .card::after {
        content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 14px;
      }
      .card[hidden] { display: none; }

      .head {
        display: flex; justify-content: space-between; align-items: center;
        gap: 10px; margin-bottom: 8px;
      }
      .head-left { display: flex; align-items: center; gap: 7px; min-width: 0; flex-wrap: wrap; }
      .title { font-size: 13px; font-weight: 650; letter-spacing: -0.01em; }
      .badge {
        display: inline-flex; align-items: center; gap: 4px;
        height: 20px; padding: 0 8px; border-radius: 999px;
        border: 1px solid var(--tp-border);
        background: var(--tp-panel); color: var(--tp-muted);
        font-size: 10px; font-weight: 500; white-space: nowrap;
      }
      .head-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
      .state-pill {
        font-size: 10px; color: var(--tp-muted); padding: 2px 6px;
        border-radius: 5px; background: var(--tp-panel);
      }
      .refresh {
        border: 1px solid var(--tp-border); background: var(--tp-panel);
        color: var(--tp-accent); cursor: pointer; font-size: 11px; font-weight: 500;
        height: 22px; padding: 0 8px; border-radius: 6px;
        transition: background 0.14s ease;
      }
      .refresh:hover { background: var(--tp-btn-hover); }

      .models-strip {
        display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px;
      }
      .model-chip {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 3px 8px; border-radius: 7px;
        border: 1px solid var(--tp-border);
        background: var(--tp-panel);
        font-size: 10.5px; color: var(--tp-muted);
        font-variant-numeric: tabular-nums;
      }
      .model-chip.active {
        border-color: var(--tp-border-accent);
        background: var(--tp-panel-accent);
        color: var(--tp-text);
      }
      .model-chip-dot {
        width: 5px; height: 5px; border-radius: 999px;
        background: var(--tp-accent); flex-shrink: 0;
      }

      .rate-strip {
        margin-bottom: 9px; padding: 5px 9px; border-radius: 7px;
        border: 1px dashed var(--tp-border); background: var(--tp-panel);
        font-size: 10px; color: var(--tp-muted);
        display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap;
        font-variant-numeric: tabular-nums;
      }
      .rate-strip strong { color: var(--tp-text); font-weight: 600; }
      .fx-toggle {
        display: inline-flex; align-items: center; gap: 4px;
        height: 19px; padding: 0 7px; border-radius: 999px;
        border: 1px solid var(--tp-border-accent);
        background: var(--tp-panel-accent); color: var(--tp-accent);
        font-size: 10px; font-weight: 600; cursor: pointer;
        transition: background 0.14s ease;
        white-space: nowrap;
      }
      .fx-toggle:hover { background: var(--tp-btn-hover); }
      .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      @media (max-width: 540px) { .cols { grid-template-columns: 1fr; } }

      .panel {
        padding: 11px 12px; border-radius: 10px;
        border: 1px solid var(--tp-border);
        background: var(--tp-panel);
      }
      .panel.accent {
        border-color: var(--tp-border-accent);
        background: var(--tp-panel-accent);
      }
      .panel-tag {
        display: flex; justify-content: space-between; align-items: center;
        gap: 6px; font-size: 11px; font-weight: 600; color: var(--tp-muted);
        margin-bottom: 4px;
      }
      .panel.accent .panel-tag > span:first-child { color: var(--tp-accent); }
      .turn-nav {
        display: inline-flex; align-items: center; gap: 4px;
      }
      .turn-btn {
        width: 18px; height: 18px; padding: 0; border-radius: 5px;
        border: 1px solid var(--tp-border); background: var(--tp-panel);
        color: var(--tp-text); font-size: 11px; line-height: 1;
        display: inline-flex; align-items: center; justify-content: center;
        cursor: pointer; transition: background 0.12s ease;
      }
      .turn-btn:hover:not(:disabled) { background: var(--tp-btn-hover); border-color: var(--tp-border-accent); }
      .turn-btn:disabled { opacity: 0.35; cursor: default; }
      .turn-idx-btn {
        height: 18px; padding: 0 6px; border-radius: 5px;
        border: 1px solid var(--tp-border); background: var(--tp-panel);
        color: var(--tp-accent); font-size: 10px; font-weight: 600;
        cursor: pointer; font-variant-numeric: tabular-nums;
      }
      .turn-idx-btn:hover { background: var(--tp-btn-hover); border-color: var(--tp-border-accent); }
      .turn-drawer {
        margin-top: 8px; padding: 7px 9px; border-radius: 9px;
        border: 1px solid var(--tp-border); background: var(--tp-panel);
        max-height: 148px; overflow-y: auto;
      }
      .turn-drawer-head {
        display: flex; justify-content: space-between; align-items: center;
        font-size: 10px; color: var(--tp-muted); margin-bottom: 5px;
      }
      .turn-row {
        display: grid; grid-template-columns: auto 1fr auto auto; gap: 8px; align-items: center;
        padding: 4px 6px; border-radius: 6px; cursor: pointer;
        font-size: 10.5px; font-variant-numeric: tabular-nums;
      }
      .turn-row:hover { background: var(--tp-btn-hover); }
      .turn-row.active { background: var(--tp-panel-accent); color: var(--tp-text); font-weight: 600; }
      .turn-row-m { color: var(--tp-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .turn-row-cost { color: var(--tp-ok-fg); font-weight: 600; }
      .big-row {
        display: flex; justify-content: space-between; align-items: baseline; gap: 8px;
      }
      .big-num {
        font-size: 20px; font-weight: 700; line-height: 1.2;
        letter-spacing: -0.02em; font-variant-numeric: tabular-nums;
      }
      .big-unit { font-size: 11px; font-weight: 500; color: var(--tp-muted); margin-left: 4px; }
      .cost-pill {
        font-size: 12px; font-weight: 700; line-height: 1.2;
        padding: 2px 7px; border-radius: 6px;
        background: var(--tp-ok-bg); color: var(--tp-ok-fg);
        border: 1px solid var(--tp-ok-bd);
        font-variant-numeric: tabular-nums; white-space: nowrap;
      }
      .cost-pill.unknown {
        background: var(--tp-panel); color: var(--tp-muted); border-color: var(--tp-border);
        font-weight: 500; font-size: 10.5px;
      }
      .sub { font-size: 10.5px; color: var(--tp-muted); margin: 2px 0 9px; }

      .kv {
        display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 5px 8px;
        font-size: 11px; font-variant-numeric: tabular-nums;
      }
      .k { color: var(--tp-muted); white-space: nowrap; }
      .v { text-align: right; font-weight: 600; white-space: nowrap; }
      .v.saved { color: var(--tp-ok-fg); }

      .ctx-box {
        margin-top: 10px; padding: 11px 12px; border-radius: 10px;
        border: 1px solid var(--tp-border); background: var(--tp-panel);
      }
      .ctx-head {
        display: flex; justify-content: space-between; align-items: baseline;
        gap: 8px; margin-bottom: 7px; font-size: 11px; flex-wrap: wrap;
      }
      .ctx-title { font-weight: 600; }
      .ctx-total { color: var(--tp-muted); font-variant-numeric: tabular-nums; font-size: 10.5px; }
      .ctx-total strong { color: var(--tp-text); font-weight: 600; }

      .bar-track {
        display: flex; width: 100%; height: 9px; border-radius: 999px;
        overflow: hidden; gap: 1.5px; background: rgba(148, 163, 184, 0.16);
        margin-bottom: 8px; position: relative;
      }
      .bar-seg { height: 100%; min-width: 2px; border-radius: 1px; transition: width 0.25s ease; }

      .ctx-legend {
        display: grid; grid-template-columns: 1fr 1fr; gap: 5px 14px;
        font-size: 10.5px; font-variant-numeric: tabular-nums;
      }
      @media (max-width: 460px) { .ctx-legend { grid-template-columns: 1fr; } }
      .leg-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .leg-left { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--tp-muted); }
      .leg-dot { width: 7px; height: 7px; border-radius: 999px; flex-shrink: 0; }
      .leg-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .leg-val { font-weight: 600; white-space: nowrap; }

      .ctx-actions {
        margin-top: 10px; padding-top: 9px;
        border-top: 1px dashed var(--tp-border);
        display: flex; justify-content: space-between; align-items: center;
        gap: 8px; flex-wrap: wrap;
      }
      .adv-btn {
        display: inline-flex; align-items: center; gap: 5px;
        height: 25px; padding: 0 9px; border-radius: 7px;
        font-size: 11px; font-weight: 600; cursor: pointer;
        border: 1px solid transparent; transition: filter 0.14s ease;
      }
      .adv-btn:hover { filter: brightness(1.06); }
      .adv-btn[data-level="ok"] { background: var(--tp-ok-bg); color: var(--tp-ok-fg); border-color: var(--tp-ok-bd); }
      .adv-btn[data-level="warn"] { background: var(--tp-warn-bg); color: var(--tp-warn-fg); border-color: var(--tp-warn-bd); }
      .adv-btn[data-level="danger"] { background: var(--tp-danger-bg); color: var(--tp-danger-fg); border-color: var(--tp-danger-bd); }
      .adv-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; flex-shrink: 0; }

      .compact-btn {
        display: inline-flex; align-items: center; gap: 5px;
        height: 25px; padding: 0 10px; border-radius: 7px;
        border: 1px solid var(--tp-border-accent);
        background: var(--tp-panel-accent);
        color: var(--tp-accent); font-size: 11px; font-weight: 600;
        cursor: pointer; transition: background 0.14s ease;
      }
      .compact-btn:hover:not(:disabled) { background: var(--tp-btn-hover); }
      .compact-btn:disabled { opacity: 0.6; cursor: progress; }

      .adv-detail {
        margin-top: 7px; padding: 7px 9px; border-radius: 7px;
        background: var(--tp-panel); border: 1px solid var(--tp-border);
        font-size: 10.5px; line-height: 1.45; color: var(--tp-muted);
      }
      .adv-detail[hidden] { display: none; }
      .compact-msg {
        margin-top: 6px; font-size: 10.5px; color: var(--tp-accent);
      }
      .compact-msg.err { color: var(--tp-danger-fg); }
      .compact-msg[hidden] { display: none; }

      .foot {
        margin-top: 9px; padding-top: 7px;
        border-top: 1px solid var(--tp-border);
        display: flex; justify-content: space-between; align-items: center;
        gap: 6px 12px; flex-wrap: wrap;
        font-size: 10px; color: var(--tp-muted);
        user-select: text;
      }
      .foot-id {
        font-weight: 500; color: var(--tp-text);
        max-width: 62%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .err { color: #ef4444; font-size: 11.5px; line-height: 1.5; padding: 6px 0; }
    `;

    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = String(text);
      return n;
    };

    const wrap = el('div', 'wrap');
    const btn = el('button', 'btn');
    btn.type = 'button';
    const dot = el('span', 'dot');
    const zeroMoney = currency === 'CNY' ? '¥0.00' : '$0.00';
    const lblTxt = el('span', 'lbl-txt', `会话 0 (${zeroMoney}) · 上轮 0 (${zeroMoney})`);
    btn.append(dot, lblTxt);

    const card = el('div', 'card');
    card.hidden = true;

    const head = el('div', 'head');
    const headLeft = el('div', 'head-left');
    const titleEl = el('span', 'title', '会话 Token 透视');
    const modelBadge = el('span', 'badge', '');
    modelBadge.hidden = true;
    headLeft.append(titleEl, modelBadge);

    const headRight = el('div', 'head-right');
    const statePill = el('span', 'state-pill', '悬浮预览');
    const refreshBtn = el('button', 'refresh', '刷新');
    refreshBtn.type = 'button';
    headRight.append(statePill, refreshBtn);
    head.append(headLeft, headRight);

    const bodyEl = el('div', 'body', '加载中...');
    const footEl = el('div', 'foot', '');
    card.append(head, bodyEl, footEl);

    function syncButtonAttr() {
      host.setAttribute('data-light', isLightTheme() ? '1' : '0');
      btn.setAttribute('data-open', cardOpen ? '1' : '0');
      btn.setAttribute('data-pinned', pinned ? '1' : '0');
      statePill.textContent = pinned ? '已固定 · 点空白处关闭' : '悬浮预览 · 点击固定';
    }

    function buildStatPanel({ tag, countText, headerRight, total, costUsd, fxRate, hasPricing, sub, rows, accent }) {
      const panel = el('div', accent ? 'panel accent' : 'panel');
      const tagRow = el('div', 'panel-tag');
      tagRow.append(el('span', '', tag), headerRight || el('span', '', countText));

      const bigRow = el('div', 'big-row');
      const numRow = el('div', 'big-num');
      numRow.append(document.createTextNode(fmtNum(total)), el('span', 'big-unit', 'tok'));
      const costBadge = el(
        'span',
        hasPricing ? 'cost-pill' : 'cost-pill unknown',
        hasPricing ? fmtMoney(costUsd, fxRate) : '未知单价'
      );
      bigRow.append(numRow, costBadge);

      const kv = el('div', 'kv');
      for (const [k, v, cls] of rows) {
        kv.append(el('span', 'k', k), el('span', cls ? `v ${cls}` : 'v', v));
      }
      panel.append(tagRow, bigRow, el('div', 'sub', sub), kv);
      return panel;
    }

    function buildContextSection(d) {
      const box = el('div', 'ctx-box');
      const breakdown = d.contextBreakdown || {};
      const items = breakdown.items || [];
      const curCtx = d.latestContextTokens || breakdown.totalContextTokens || 0;
      const maxCtx = d.maxContextTokens || 512000;
      const usedPct = (d.usedRatio || 0) * 100;
      const remPct = (d.remainingRatio || 0) * 100;
      const remTok = d.remainingTokens || 0;

      const cHead = el('div', 'ctx-head');
      const cTotal = el('span', 'ctx-total');
      cTotal.append(
        document.createTextNode('当前 '),
        el('strong', '', fmtShort(curCtx)),
        document.createTextNode(` / ${fmtShort(maxCtx)} · 已用 `),
        el('strong', '', `${usedPct.toFixed(1)}%`),
        document.createTextNode(` · 距上限还剩 `),
        el('strong', '', `${remPct.toFixed(1)}% (${fmtShort(remTok)})`)
      );
      cHead.append(el('span', 'ctx-title', '上下文构成 & 容量管理'), cTotal);

      // Track scaled against maxContextTokens so remaining capacity is visually clear
      const track = el('div', 'bar-track');
      const totalItemsTok = items.reduce((sum, it) => sum + (it.tokens || 0), 0);
      const scaleDenominator = Math.max(maxCtx, totalItemsTok, 1);
      for (const it of items) {
        if (it.tokens <= 0) continue;
        const pctOfMax = (it.tokens / scaleDenominator) * 100;
        const seg = el('div', 'bar-seg');
        seg.style.width = `${Math.max(0.8, pctOfMax).toFixed(2)}%`;
        seg.style.background = it.color;
        seg.title = `${it.label}: ${fmtNum(it.tokens)} tok (占上下文 ${(it.ratio * 100).toFixed(1)}% · 占上限 ${pctOfMax.toFixed(1)}%)`;
        track.appendChild(seg);
      }

      const legend = el('div', 'ctx-legend');
      for (const it of items) {
        const row = el('div', 'leg-item');
        const left = el('div', 'leg-left');
        const cDot = el('span', 'leg-dot');
        cDot.style.background = it.color;
        left.append(cDot, el('span', 'leg-lbl', it.label));
        const pct = (it.ratio * 100).toFixed(1) + '%';
        row.append(left, el('span', 'leg-val', `${fmtShort(it.tokens)} (${pct})`));
        legend.appendChild(row);
      }

      const health = evaluateContextHealth(d);
      const actions = el('div', 'ctx-actions');

      const advBtn = el('button', 'adv-btn');
      advBtn.type = 'button';
      advBtn.setAttribute('data-level', health.level);
      advBtn.title = '点击查看是否需要重开上下文的详细判断';
      advBtn.append(el('span', 'adv-dot'), el('span', '', health.badge));

      const compactBtn = el('button', 'compact-btn', '⚡ 压缩上下文 (/compact)');
      compactBtn.type = 'button';
      compactBtn.title = '向当前对话主动发送 /compact 指令以打包压缩上下文';

      actions.append(advBtn, compactBtn);

      const advDetail = el('div', 'adv-detail', health.detail);
      advDetail.hidden = !adviceOpen;

      const compactMsg = el('div', 'compact-msg', '');
      compactMsg.hidden = true;

      advBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        adviceOpen = !adviceOpen;
        advDetail.hidden = !adviceOpen;
      });

      compactBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        compactBtn.disabled = true;
        compactBtn.textContent = '正在发送 /compact...';
        compactMsg.hidden = true;

        const res = await triggerCompactCommand(host);
        compactBtn.disabled = false;
        compactBtn.textContent = '⚡ 压缩上下文 (/compact)';
        compactMsg.className = res.ok ? 'compact-msg' : 'compact-msg err';
        compactMsg.textContent = res.message;
        compactMsg.hidden = false;

        if (res.ok) {
          setTimeout(() => {
            closeNow();
          }, 900);
        }
      });

      box.append(cHead, track, legend, actions, advDetail, compactMsg);
      return box;
    }

    function renderError(msg) {
      bodyEl.textContent = '';
      bodyEl.appendChild(el('div', 'err', msg));
    }

    function updatePillSummary(d) {
      if (!d) return;
      const fx = getFxRate(d);
      const lt = d.lastTurn || {};
      const ltShort = fmtShort(lt.totalTokens || 0);
      const totalCostPart =
        (d.pricedCalls || 0) > 0 || (d.totalTokens || 0) === 0 ? ` (${fmtMoney(d.costUsd || 0, fx)})` : '';
      const ltCostPart =
        (lt.pricedCalls || 0) > 0 || (lt.totalTokens || 0) === 0 ? ` (${fmtMoney(lt.costUsd || 0, fx)})` : '';
      lblTxt.textContent = `会话 ${fmtShort(d.totalTokens || 0)}${totalCostPart} · 上轮 ${ltShort}${ltCostPart}`;
    }

    function renderStats(d) {
      lastData = d;
      bodyEl.textContent = '';
      const fx = getFxRate(d);
      const unitLabel = currency === 'CNY' ? '¥' : '$';
      const models = Array.isArray(d.modelsUsed) ? d.modelsUsed : [];
      if (models.length > 1) {
        modelBadge.textContent = `当前: ${d.latestModel} · 共 ${models.length} 个模型`;
        modelBadge.hidden = false;
      } else if (d.latestModel) {
        modelBadge.textContent = `当前模型: ${d.latestModel}`;
        modelBadge.hidden = false;
      } else {
        modelBadge.hidden = true;
      }

      if (models.length > 1) {
        const strip = el('div', 'models-strip');
        for (const m of models) {
          const chip = el('span', m.isLatest ? 'model-chip active' : 'model-chip');
          if (m.isLatest) chip.appendChild(el('span', 'model-chip-dot'));
          const costPart = m.pricedCalls > 0 ? ` · ${fmtMoney(m.costUsd, fx)}` : '';
          chip.appendChild(
            document.createTextNode(
              `${m.name} · ${m.calls}次 / ${fmtShort(m.totalTokens)}${costPart}`
            )
          );
          if (m.pricing) {
            chip.title = `${m.pricing.family} 官网单价 (${unitLabel}/1M tok): 输入 ${fmtRate(m.pricing.input, fx)} · 缓存读 ${fmtRate(m.pricing.cacheRead, fx)} · 缓存写 ${fmtRate(m.pricing.cacheWrite, fx)} · 输出 ${fmtRate(m.pricing.output, fx)}`;
          }
          strip.appendChild(chip);
        }
        bodyEl.appendChild(strip);
      }

      if (d.latestPricing) {
        const p = d.latestPricing;
        const rateStrip = el('div', 'rate-strip');
        const left = el('span', '', `官网单价 (${p.family} · ${unitLabel}/1M)`);
        const fxBtn = el(
          'button',
          'fx-toggle',
          currency === 'CNY' ? `RMB ¥ · 1$≈¥${fx.toFixed(2)}` : `USD $ · 切至 ¥`
        );
        fxBtn.type = 'button';
        fxBtn.title = `点击切换人民币 / 美元显示（当前参考汇率 1 USD = ${fx.toFixed(4)} CNY，来源：${d.exchangeRate?.source === 'live' ? '实时汇率' : '最新基准'}）`;
        fxBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          currency = currency === 'CNY' ? 'USD' : 'CNY';
          try {
            localStorage.setItem('agy_x_currency', currency);
          } catch {}
          updatePillSummary(lastData);
          renderStats(lastData);
        });

        const right = el('span', '');
        right.append(
          document.createTextNode('入 '),
          el('strong', '', fmtRate(p.input, fx)),
          document.createTextNode(' · 缓读 '),
          el('strong', '', fmtRate(p.cacheRead, fx)),
          document.createTextNode(' · 缓写 '),
          el('strong', '', fmtRate(p.cacheWrite, fx)),
          document.createTextNode(' · 出 '),
          el('strong', '', fmtRate(p.output, fx))
        );
        rateStrip.append(left, fxBtn, right);
        bodyEl.appendChild(rateStrip);
      }

      const buildCostRows = (b) => {
        const hasP = (b.pricedCalls || 0) > 0;
        if (!hasP) return [];
        const cacheTotalUsd = (b.cacheReadCostUsd || 0) + (b.cacheWriteCostUsd || 0);
        const rows = [
          [
            '费用拆解',
            `入 ${fmtMoney(b.inputCostUsd, fx)} · 缓 ${fmtMoney(cacheTotalUsd, fx)} · 出 ${fmtMoney(b.outputCostUsd, fx)}`,
          ],
        ];
        if ((b.cacheSavedUsd || 0) > 0.0001) {
          rows.push(['缓存已省', `-${fmtMoney(b.cacheSavedUsd, fx)}`, 'saved']);
        }
        return rows;
      };

      const turns = Array.isArray(d.turns) && d.turns.length > 0 ? d.turns : d.lastTurn?.calls ? [d.lastTurn] : [];
      if (activeTurnIndex < 0 || activeTurnIndex >= turns.length) {
        activeTurnIndex = Math.max(0, turns.length - 1);
      }
      const viewTurn = turns[activeTurnIndex] || d.lastTurn || {};
      const isLatestTurn = turns.length === 0 || activeTurnIndex === turns.length - 1;
      const turnNo = viewTurn.turnIndex || (turns.length > 0 ? activeTurnIndex + 1 : 0);

      const cols = el('div', 'cols');
      const totalPanel = buildStatPanel({
        tag: '累计总消耗',
        countText: `${d.calls} 次请求`,
        total: d.totalTokens,
        costUsd: d.costUsd || 0,
        fxRate: fx,
        hasPricing: (d.pricedCalls || 0) > 0 || (d.totalTokens || 0) === 0,
        sub: `主会话共 ${turns.length || 0} 轮历史吞吐（含重复缓存读）`,
        accent: false,
        rows: [
          ['新增输入', fmtNum(d.inputTokens)],
          ['输出总计', fmtNum(d.outputTokens)],
          ['└ 思考 / 正文', `${fmtShort(d.thinkingOutputTokens)} / ${fmtShort(d.responseOutputTokens)}`],
          ['缓存读取', fmtNum(d.cacheReadTokens)],
          ['累计命中率', (d.cacheHitRate * 100).toFixed(1) + '%'],
          ...buildCostRows(d),
        ],
      });

      const turnNav = el('span', 'turn-nav');
      const prevBtn = el('button', 'turn-btn', '‹');
      prevBtn.type = 'button';
      prevBtn.title = '查看上一轮';
      prevBtn.disabled = turns.length <= 1 || activeTurnIndex <= 0;
      prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (activeTurnIndex > 0) {
          activeTurnIndex -= 1;
          renderStats(lastData);
        }
      });

      const idxBtn = el('button', 'turn-idx-btn', turns.length > 0 ? `${turnNo}/${turns.length}` : '0/0');
      idxBtn.type = 'button';
      idxBtn.title = '点击展开/收起全部轮次记录';
      idxBtn.disabled = turns.length === 0;
      idxBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        turnListOpen = !turnListOpen;
        renderStats(lastData);
      });

      const nextBtn = el('button', 'turn-btn', '›');
      nextBtn.type = 'button';
      nextBtn.title = '查看下一轮';
      nextBtn.disabled = turns.length <= 1 || activeTurnIndex >= turns.length - 1;
      nextBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (activeTurnIndex < turns.length - 1) {
          activeTurnIndex += 1;
          renderStats(lastData);
        }
      });
      turnNav.append(prevBtn, idxBtn, nextBtn, el('span', '', `· ${viewTurn.calls || 0}次`));

      const turnSub =
        turns.length > 0
          ? `${isLatestTurn ? `最新第 ${turnNo} 轮` : `历史第 ${turnNo} 轮`} · ${viewTurn.model || d.latestModel || '—'}`
          : '仅保留每轮对话的聚合开销';

      const lastPanel = buildStatPanel({
        tag: isLatestTurn ? '上一轮消耗' : `第 ${turnNo} 轮消耗`,
        headerRight: turnNav,
        total: viewTurn.totalTokens || 0,
        costUsd: viewTurn.costUsd || 0,
        fxRate: fx,
        hasPricing: (viewTurn.pricedCalls || 0) > 0 || (viewTurn.totalTokens || 0) === 0,
        sub: turnSub,
        accent: true,
        rows: [
          ['新增输入', fmtNum(viewTurn.inputTokens || 0)],
          ['输出总计', fmtNum(viewTurn.outputTokens || 0)],
          ['└ 思考 / 正文', `${fmtShort(viewTurn.thinkingOutputTokens || 0)} / ${fmtShort(viewTurn.responseOutputTokens || 0)}`],
          ['缓存读取', fmtNum(viewTurn.cacheReadTokens || 0)],
          ['本轮命中 / TTFT', `${((viewTurn.cacheHitRate || 0) * 100).toFixed(1)}% · ${viewTurn.ttft || d.latestTtft || '—'}`],
          ...buildCostRows(viewTurn),
        ],
      });

      cols.append(totalPanel, lastPanel);
      bodyEl.appendChild(cols);

      if (turnListOpen && turns.length > 0) {
        const drawer = el('div', 'turn-drawer');
        const dHead = el('div', 'turn-drawer-head');
        dHead.append(
          el('span', '', `已自动保存全部 ${turns.length} 轮记录 (~/.agy-x/history/)`),
          el('span', '', '点击任意轮次切换详情')
        );
        drawer.appendChild(dHead);
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          const t = turns[i];
          const row = el('div', i === activeTurnIndex ? 'turn-row active' : 'turn-row');
          row.append(
            el('span', '', `第 ${t.turnIndex} 轮 (${t.calls}次)`),
            el('span', 'turn-row-m', t.model || '—'),
            el('span', '', `${fmtShort(t.totalTokens)} tok`),
            el('span', 'turn-row-cost', t.pricedCalls > 0 ? fmtMoney(t.costUsd, fx) : '—')
          );
          row.addEventListener('click', (e) => {
            e.stopPropagation();
            activeTurnIndex = i;
            renderStats(lastData);
          });
          drawer.appendChild(row);
        }
        bodyEl.appendChild(drawer);
      }

      bodyEl.appendChild(buildContextSection(d));
    }

    async function loadAndRender(force = false) {
      syncButtonAttr();
      const cid = findCascadeId(host);
      if (!cid) {
        lastFetchCid = '';
        lastFetchAt = 0;
        activeTurnIndex = -1;
        turnListOpen = false;
        modelBadge.hidden = true;
        const emptyData = {
          cascadeId: '',
          exchangeRate: { rate: DEFAULT_FX_RATE, source: 'fallback', updatedAt: '2026-12-08' },
          totalSteps: 0,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          thinkingOutputTokens: 0,
          responseOutputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 0,
          cacheHitRate: 0,
          costUsd: 0,
          pricedCalls: 0,
          turns: [],
          lastTurn: {
            turnIndex: 0,
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            thinkingOutputTokens: 0,
            responseOutputTokens: 0,
            cacheReadTokens: 0,
            totalTokens: 0,
            cacheHitRate: 0,
            costUsd: 0,
            pricedCalls: 0,
          },
          modelsUsed: [],
          latestContextTokens: 0,
          maxContextTokens: 512000,
          usedRatio: 0,
          remainingTokens: 512000,
          remainingRatio: 1,
          latestModel: '',
          latestPricing: null,
          latestTtft: '',
          contextBreakdown: { source: 'estimated', totalContextTokens: 0, maxContextTokens: 512000, items: [] },
        };
        updatePillSummary(emptyData);
        renderStats(emptyData);
        footEl.textContent = '';
        footEl.append(
          el('span', 'foot-id', '新会话 · 暂无对话记录'),
          el('span', '', '发送首条消息后自动开始统计')
        );
        return;
      }
      const now = Date.now();
      if (!force && cid === lastFetchCid && now - lastFetchAt < CACHE_TTL_MS && bodyEl.querySelector('.cols')) {
        return;
      }
      if (inFlight) return;
      inFlight = true;
      if (!bodyEl.querySelector('.cols')) {
        bodyEl.textContent = '正在读取会话统计...';
      }
      try {
        const prevCid = lastFetchCid;
        const prevTurnLen = Array.isArray(lastData?.turns) ? lastData.turns.length : 0;
        const wasOnLatest = activeTurnIndex < 0 || (prevTurnLen > 0 && activeTurnIndex === prevTurnLen - 1);
        const d = await queryTokens(cid);
        lastFetchAt = Date.now();
        lastFetchCid = cid;
        const newTurnLen = Array.isArray(d.turns) ? d.turns.length : 0;
        if (cid !== prevCid || wasOnLatest || activeTurnIndex >= newTurnLen) {
          activeTurnIndex = Math.max(0, newTurnLen - 1);
        }
        if (cid !== prevCid) {
          turnListOpen = false;
        }
        updatePillSummary(d);
        renderStats(d);
        footEl.textContent = '';
        const srcText = d.contextBreakdown?.source === 'exact' ? '官方精准拆解' : '字符估算拆解';
        const convTitle = String(d.conversationTitle || findConversationTitle(cid) || d.cascadeId).trim();
        const footTitleEl = el('span', 'foot-id', `会话: ${convTitle}`);
        footTitleEl.title = `${convTitle}\nID: ${d.cascadeId}`;
        footEl.append(
          footTitleEl,
          el('span', '', `最大上下文: ${fmtNum(d.maxContextTokens)} (${srcText})`)
        );
      } catch (err) {
        renderError('查询失败：' + String(err?.message || err));
        const convTitle = findConversationTitle(cid) || cid;
        footEl.textContent = `会话: ${convTitle}`;
      } finally {
        inFlight = false;
      }
    }

    function positionCard() {
      card.style.left = '';
      card.style.right = '0';
      const rect = card.getBoundingClientRect();
      if (rect.left < 12) {
        const shift = 12 - rect.left;
        const hostRect = host.getBoundingClientRect();
        const maxRightShift = Math.max(0, window.innerWidth - hostRect.right - 12);
        card.style.right = `-${Math.min(shift, maxRightShift)}px`;
      }
    }

    function openCard({ pin = false, force = false } = {}) {
      if (hoverCloseTimer) {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
      if (pin) pinned = true;
      cardOpen = true;
      card.hidden = false;
      syncButtonAttr();
      positionCard();
      void loadAndRender(force);
    }

    function scheduleClose() {
      if (pinned) return;
      if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
      hoverCloseTimer = setTimeout(() => {
        hoverCloseTimer = null;
        if (!pinned) {
          cardOpen = false;
          card.hidden = true;
          syncButtonAttr();
        }
      }, 240);
    }

    function closeNow() {
      if (hoverCloseTimer) {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
      pinned = false;
      cardOpen = false;
      card.hidden = true;
      syncButtonAttr();
    }

    wrap.addEventListener('mouseenter', () => openCard({ pin: false, force: false }));
    wrap.addEventListener('mouseleave', () => scheduleClose());

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (cardOpen && pinned) {
        closeNow();
      } else {
        openCard({ pin: true, force: true });
      }
    });

    refreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void loadAndRender(true);
    });

    card.addEventListener('click', (e) => e.stopPropagation());

    wrap.append(btn, card);
    shadow.append(style, wrap);
    return {
      host,
      closeNow,
      prefetch: () => void loadAndRender(false),
      syncTheme: syncButtonAttr,
    };
  }

  function findRightGroupAnchor(footer) {
    const rightMarker = footer.querySelector(
      '[data-testid="permissions-selector-trigger"], [data-testid="input-send-button"], [data-testid="send-button"], #ag-prism-pulse-bar, [data-ag-prism-pulse-bar], #ag-pulse-status-bar'
    );
    let node = rightMarker;
    while (node && node.parentNode !== footer) {
      node = node.parentNode;
    }
    return node && node.parentNode === footer ? node : null;
  }

  function ensureMounted() {
    const footer = findMountTarget();
    if (!footer) return;

    const rightAnchor = findRightGroupAnchor(footer);
    const existing = document.getElementById(HOST_ID);
    if (existing && existing.parentNode === footer) {
      if (rightAnchor && existing.nextElementSibling !== rightAnchor) {
        footer.insertBefore(existing, rightAnchor);
      }
      currentHost?.syncTheme?.();
      const cid = findCascadeId(existing);
      if (cid !== lastFetchCid) {
        currentHost?.prefetch?.();
      }
      return;
    }
    if (existing) existing.remove();

    const ui = createPillHost();
    currentHost = ui;
    ui.syncTheme();

    if (rightAnchor) {
      footer.insertBefore(ui.host, rightAnchor);
    } else {
      footer.appendChild(ui.host);
    }
    ui.prefetch();
  }

  docClickHandler = (e) => {
    if (!cardOpen || !currentHost) return;
    if (!currentHost.host.contains(e.target)) {
      currentHost.closeNow();
    }
  };
  document.addEventListener('click', docClickHandler, true);

  observer = new MutationObserver(() => {
    ensureMounted();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  ensureMounted();

  window.__myTokenPillCleanup = () => {
    if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
    observer?.disconnect();
    if (docClickHandler) document.removeEventListener('click', docClickHandler, true);
    document.getElementById(HOST_ID)?.remove();
    PENDING.clear();
  };
})();
