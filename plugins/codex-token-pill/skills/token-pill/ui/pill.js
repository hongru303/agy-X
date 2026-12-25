// Runs in a named, isolated renderer world. No access to drafts or chat text.
(function installPill(host, css) {
  const key = '__tokenPillV2';
  globalThis[key]?.destroy();
  const codex = host === 'codex';
  const faces = ['🥳','😄','😊','🙂','😌','😐','😅','😟','😰','🥵'];
  const fmt = n => n == null ? '—' : Number(n).toLocaleString('en-US');
  const small = n => n == null ? '—' : n >= 1e6 ? +(n/1e6).toFixed(2)+'M' : n >= 1000 ? +(n/1000).toFixed(1)+'k' : ''+n;
  const pct = n => Number.isFinite(n) ? (n*100).toFixed(1)+'%' : '—';
  const money = n => n == null ? '未计价' : n > 0 && n < .0001 ? '<$0.0001' :
    '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:n<.01?4:2});
  const partial = (cost,total) => cost.unpricedCalls>0 || cost.pricedTokens!==total;
  const level = n => n >= .7 ? 'var(--ok)' : n >= .3 ? 'var(--mid)' : 'var(--low)';
  const period = n => n === 10080 ? '每周' : n % 60 ? n+' 分钟' : n/60+' 小时';
  const isVisible = n => n && n.isConnected && n.getClientRects().length &&
    n.getBoundingClientRect().width > 0 && !n.closest('[hidden],[inert],[aria-hidden=true]') &&
    getComputedStyle(n).visibility !== 'hidden';
  const find = (root,sel) => [...root.querySelectorAll(sel)].find(isVisible);
  const el = (tag,cls,text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const row = (cls,...children) => { const n = el('div',cls); n.append(...children); return n; };
  const label = (s,cls='') => el('span',cls,s);
  function button(text, hint, action, cls='cmd') {
    const n = el('button',cls,text);
    n.type='button';
    n.setAttribute('aria-label',hint);
    n.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();action()});
    return n;
  }

  // A host is an ordinary child in the footer's horizontal layout. No screen coordinates for the pill.
  function slot() {
    if (!codex) {
      const f = find(document,'.agy-composer-footer,[data-testid="input-box-bottom-toolbar"]');
      if (!f) return;
      let before = f.querySelector('[data-testid="permissions-selector-trigger"],[data-testid="input-send-button"],[data-testid="send-button"],#ag-prism-pulse-bar,[data-ag-prism-pulse-bar]');
      while (before && before.parentElement !== f) before = before.parentElement;
      return {root:f, target:f, before};
    }
    const roots = [...document.querySelectorAll('[data-codex-composer-root],form[data-composer-placement]')]
      .filter(n=>!n.closest('[hidden],[inert],[aria-hidden=true]') && n.dataset.composerPlacement!=='home');
    for (const root of roots) {
      const trailing = root.querySelector('[data-composer-trailing-controls]');
      const footer = find(root,'[data-composer-footer-responsive],[data-composer-rows],[class*="ComposerLayoutFooter"],[class*="ComposerFooter-"]');
      const rail = find(root,'[data-composer-utility-bar-scroll-area]');
      const group = n => n && [n,...n.querySelectorAll('div')].find(x =>
        isVisible(x) && getComputedStyle(x).display.includes('flex') &&
        getComputedStyle(x).flexDirection==='row' && !x.closest('button,[contenteditable=true]') &&
        x.querySelector('button,[role=button]'));
      const right = group(trailing);
      if (right) return {root,target:right,before:[...right.children].find(c=>c!==mount)};
      const model = find(root,'[data-composer-model-picker]');
      if (model && getComputedStyle(model.parentElement).display.includes('flex'))
        return {root,target:model.parentElement,before:model.nextElementSibling===mount?mount.nextElementSibling:model.nextElementSibling};
      const left = group(root.querySelector('[data-composer-leading-controls]'));
      if (left) return {root,target:left};
      if (rail?.firstElementChild) return {root,target:rail.firstElementChild};
      if (footer) {
        const target = group(footer);
        if (target) return {root,target,before:target.lastElementChild===mount ? null:target.lastElementChild};
      }
    }
  }
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  function active(root) {
    if (!codex) {
      const a = root.closest('[data-cascade-id]') ||
        find(root.closest('[data-testid="conversation-view"],main,[role=main]') || document,
          '[data-cascade-id]:not(aside *,nav *)');
      const id = a?.dataset.cascadeId || location.pathname.match(/\/c\/([a-f0-9-]+)/i)?.[1];
      return /^[a-f0-9-]{8,80}$/i.test(id||'') ? id : '';
    }
    const path = location.hash+' '+location.pathname;
    const route = path.match(/\/local\/([a-f0-9-]{36})(?![a-f0-9-])/i)?.[1];
    const portal = root.querySelector('[data-above-composer-conversation-id]')?.dataset.aboveComposerConversationId;
    const current = document.querySelector('[data-app-action-sidebar-thread-active="true"][data-app-action-sidebar-thread-id]');
    return [route,portal,current?.dataset.appActionSidebarThreadId].find(v=>uuid.test(v||'')) || '';
  }
  const mount = el('span');
  mount.id = 'token-pill-inline-v2';
  const shadow = mount.attachShadow({mode:'closed'});
  const style = el('style',null,css);
  const toggle = button('','查看会话 Token 和上下文',()=>pin('detail'),'tokens');
  const orbs = row('orbs');
  const line = row('line',toggle,orbs);
  const box = el('section','box');
  box.setAttribute('aria-label','Token 透视');
  box.setAttribute('popover','manual');
  box.hidden = true;
  shadow.append(style,line,box);
  const abort = new AbortController(), signal = abort.signal;
  let ratesOpen = false;
  let data, locationKey, manual = '', force = false, turn = null, pinned = false, mode = '';
  let lastTick = Date.now(), lastSignature = '', hideTimer, refreshTimer, lastRoot;
  function textCenter(n) {
    if(!n) return null;
    // Range geometry only. No selection changes, labels or draft contents are copied.
    const walk=document.createTreeWalker(n,NodeFilter.SHOW_TEXT);
    for (let node; (node=walk.nextNode());) {
      if (node.parentElement?.closest('svg,[aria-hidden=true],[contenteditable=true]')) continue;
      const range=document.createRange();
      range.selectNodeContents(node);
      const rect=range.getBoundingClientRect();
      if (rect.width>2 && rect.height>4) return (rect.top+rect.bottom)/2;
    }
    return null;
  }
  function align(outer,peer) {
    line.style.transform='';
    const r=line.getBoundingClientRect(), f=outer.getBoundingClientRect();
    if(!r.width || !f.width) return;
    let min=f.left+4,max=f.right-4;
    // Center the whole group in the original footer, keeping both native control groups free.
    for(const control of outer.querySelectorAll('button,[role="button"],select,[contenteditable=true],[data-composer-model-picker]')){
      if(!isVisible(control))continue;
      const c=control.getBoundingClientRect();
      if(c.bottom<=r.top || c.top>=r.bottom) continue;
      if(c.right<=r.left+1)min=Math.max(min,c.right+6);
      if(c.left>=r.right-1)max=Math.min(max,c.left-6);
    }
    for(let a=mount.parentElement; a&&a!==outer; a=a.parentElement){
      if(getComputedStyle(a).overflowX==='visible')continue;
      const c=a.getBoundingClientRect();
      min=Math.max(min,c.left);max=Math.min(max,c.right);
    }
    const goal=(f.left+f.right-r.width)/2;
    const dx=max-min>=r.width?Math.max(min,Math.min(goal,max-r.width))-r.left:0;
    const native=textCenter(peer),amount=textCenter(toggle.querySelector('.amount'));
    let dy=0;
    if (peer) {
      const a=peer.getBoundingClientRect();
      dy=native!=null && amount!=null ? native-amount : (a.top+a.bottom-r.top-r.bottom)/2;
    }
    line.style.transform='translate('+dx+'px,'+(Math.abs(dy)<=4?dy:0)+'px)';
  }
  function measure(root, target) {
    const peer = find(root,'[data-composer-model-picker] button,[data-testid="permissions-selector-trigger"]')
      || find(target,'button:not([aria-hidden=true])') || find(root,'button:not([aria-hidden=true])');
    const cs = getComputedStyle(peer||target);
    const size = Math.min(12,Math.max(10.5,parseFloat(cs.fontSize)||12));
    const h = Math.min(22, Math.max(18, Math.round((parseFloat(cs.lineHeight)||size*1.4)+3)));
    mount.style.setProperty('--tx-size',size+'px');
    mount.style.setProperty('--tx-height',h+'px');
    const rgb = getComputedStyle(target).color.match(/\d+/g);
    mount.toggleAttribute('data-night',rgb ? (+rgb[0]+ +rgb[1]+ +rgb[2])>448 :
      matchMedia('(prefers-color-scheme:dark)').matches);
    const outer = target.closest('[data-composer-footer-responsive],[data-composer-rows],.agy-composer-footer,[data-testid="input-box-bottom-toolbar"]') || root;
    const w = outer.getBoundingClientRect().width || root.getBoundingClientRect().width;
    let fit = w<340?3:w<465?2:w<620?1:0;
    line.dataset.fit = fit;
    while (fit<3 && [outer,target,root].some(n=>n.clientWidth>0 && n.scrollWidth>n.clientWidth+2))
      line.dataset.fit=++fit;
    align(outer,peer);
  }
  function sync() {
    const s = slot();
    if (!s || s.target.closest('[contenteditable=true],button')) {
      if (mount.isConnected) {close();mount.remove()}
      return null;
    }
    if (mount.parentNode!==s.target || mount.nextElementSibling!==(s.before||null)) {
      if (s.before!==mount) {
        if (mode) close();
        s.target.insertBefore(mount,s.before||null);
      }
    }
    lastRoot=s.root;
    const id = active(s.root);
    if (id!==locationKey) { locationKey=id; if (!manual) {close();data=null;turn=null;lastSignature='';paint()} }
    measure(s.root,s.target);
    if (mode) position();
    const request={id,manual,force};
    force=false;
    return request;
  }
  function position() {
    if (!mode) return;
    const anchor=mode==='detail'?line:(orbs.children[Number(mode)] || line);
    const rect = anchor.getBoundingClientRect(), width=box.offsetWidth, height=box.offsetHeight;
    box.style.left = Math.max(8,Math.min(innerWidth-width-8,(rect.left+rect.right-width)/2))+'px';
    const y = rect.top > height+12 ? rect.top-height-6 : rect.bottom+height+12 < innerHeight ? rect.bottom+6 : Math.max(8,innerHeight-height-8);
    box.style.top = Math.round(y)+'px';
  }
  function show(next) {
    clearTimeout(hideTimer);
    if (pinned && mode && mode!==next) return;
    mode=next;
    box.dataset.mode=next==='detail'?'detail':'quota';
    box.hidden=false;
    render();
    if (box.showPopover && !box.matches(':popover-open') && box.isConnected) box.showPopover();
    toggle.setAttribute('aria-expanded','true');
    position();
  }
  function pin(next) {
    if (pinned && mode===next) return close();
    pinned=false;show(next);pinned=true;render();
  }
  function close() {
    clearTimeout(hideTimer);
    pinned=false; mode='';ratesOpen=false;
    if (box.hidePopover && box.matches(':popover-open')) box.hidePopover();
    box.hidden=true;
    toggle.setAttribute('aria-expanded','false');
  }
  function leave(){clearTimeout(hideTimer);if (!pinned) hideTimer=setTimeout(close,260)}
  toggle.onmouseenter=()=>show('detail');
  line.onmouseleave=box.onmouseleave=leave;
  box.onmouseenter=()=>clearTimeout(hideTimer);
  document.addEventListener('pointerdown',e=>{ if (!e.composedPath().includes(mount)) close() },{capture:true,signal});
  document.addEventListener('keydown',e=>{if(mode&&e.key==='Escape') close()},{signal});
  window.addEventListener('resize',()=>sync(),{signal});
  window.addEventListener('scroll',position,{signal,capture:true});
  // Keep composer shortcuts and form submit handlers away from the controls.
  for (const event of ['pointerdown','mousedown','click','keydown','keyup']) {
    shadow.addEventListener(event,e=>e.stopPropagation());
  }
  function orb(g,i) {
    const info = g.label+' · '+g.buckets.map(w=>period(w.minutes)+'余 '+pct(w.left)).join(' · ');
    const b = button('', info, ()=>pin(String(i)),'orb');
    b.onmouseenter=()=>show(String(i));
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    function arc(upper,q) {
      const path = document.createElementNS(svg.namespaceURI,'path');
      path.setAttribute('d',upper?'M 2.3 9.58 A 10 10 0 0 1 21.7 9.58':'M 2.3 14.42 A 10 10 0 0 0 21.7 14.42');
      for (const [k,v] of Object.entries({fill:'none',stroke:'var(--line)','stroke-linecap':'round','stroke-width':'2',pathLength:'100'})) path.setAttribute(k,v);
      svg.append(path);
      if (q?.left>0) {
        const fg=path.cloneNode();
        fg.setAttribute('stroke',level(q.left));
        fg.setAttribute('stroke-dasharray',(q.left*100)+' 100');
        svg.append(fg);
      }
    }
    arc(true,g.buckets.find(w=>w.minutes===300) || g.buckets.find(w=>w.minutes!==10080));
    arc(false,g.buckets.find(w=>w.minutes===10080));
    b.append(svg,label(faces[g.level]));return b;
  }
  function paint() {
    const report=data||{}, last=report.turns?.at(-1);
    toggle.replaceChildren(label('','dot'),label(report.total?'会话 '+small(report.total.total):'Token','amount'));
    if(last) toggle.append(label('· '+(last.state==='进行中'?'本轮 ':'上轮 ')+small(last.usage.total),'extra'));
    if (codex && report.total && report.cost?.usd!=null) {
      const prefix=partial(report.cost,report.total.total)?'部分 ':'≈';
      toggle.append(label('· '+prefix+money(report.cost.usd),'price'));
    }
    const signature=JSON.stringify(report.groups||[]);
    if(signature!==lastSignature){orbs.replaceChildren(...(report.groups||[]).map(orb));lastSignature=signature}
    if (lastRoot && mount.isConnected) measure(lastRoot,mount.parentElement);
    if(mode) {render();position()}
  }
  function priceGuide(d) {
    const showRates=button(ratesOpen?'收起单价':'查看单价','查看或收起模型单价',()=>{
      ratesOpen=!ratesOpen;render();position();
    },'cmd');
    showRates.setAttribute('aria-expanded',String(ratesOpen));
    box.append(row('split guide',label('Codex 标准价估算 · 实际扣费以账单为准'),showRates));
    if (!ratesOpen) return;
    const panel=el('div','rates');
    panel.append(label('美元 / 百万 Token · '+d.rateDate,'muted'));
    const table=el('table');
    const head=table.insertRow();
    for (const title of ['会话模型','新增输入','缓存读取','输出','预估费用']) head.append(el('th','',title));
    for (const [name,m] of Object.entries(d.models||{})) {
      const r=table.insertRow(), rate=m.rate;
      const subtotal=(m.cost?.usd!=null && partial(m.cost,m.tokens)?'部分 ':'')+money(m.cost?.usd);
      for (const value of [name,rate?.input,rate?.cached,rate?.output,subtotal])
        r.append(el('td','',value??'—'));
    }
    panel.append(table);
    panel.append(label('按每次请求的模型计价。仅统计有单价的可见请求，未计入加速和工具费。','muted'));
    box.append(panel);
  }
  function card(title,u,description,action,cost) {
    const n=el('div','stat'), total=el('div','total',fmt(u.total));
    total.append(label('tok','unit'));
    const note=el('div','desc',description);note.title=description;
    n.append(row('split',el('strong','',title),action),total,note);
    if (codex && cost) {
      const caption=cost.usd!=null && partial(cost,u.total)?'部分预估费用':'预估费用';
      n.append(row('row estimate',label(caption),el('b','',money(cost.usd))));
    }
    const metrics=[['新增输入',fmt(Math.max(0,u.input-u.cached))],['输出总计',fmt(u.output)],
      ['推理 / 其他输出',fmt(u.reasoning)+' / '+fmt(Math.max(0,u.output-u.reasoning))],
      ['缓存读取',fmt(u.cached)],['缓存命中率',u.input ? pct(u.cached/u.input):'—']];
    for (const [name,val] of metrics)n.append(row('row',label(name,'muted'),el('b','',val)));
    return n;
  }
  function quotaRows(g) {
    for (const w of g.buckets) {
      const val=el('b','', '余 '+pct(w.left));val.style.color=level(w.left);
      const reset=w.reset ? new Date(w.reset).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 重置':'未提供重置时间';
      box.append(row('limit',label(period(w.minutes)),val,el('small','',reset)));
    }
  }
  function render() {
    const d = data||{};
    box.replaceChildren();
    const dismiss=button('×','收起',close,'arrow');
    if(mode!=='detail'){
      const g=d.groups?.[Number(mode)];
      if(!g){close();return}
      box.append(row('bodytitle',el('strong','',faces[g.level]+' '+g.label+' 剩余额度'),dismiss));
      quotaRows(g);
      box.append(row('foot',label(codex?'本地额度快照':'本地服务额度'),label(g.left>=.7?'充足':g.left>=.3?'适中':'紧张')));
      return;
    }
    const ref=button('刷新','刷新用量',()=>{force=true;ref.textContent='读取中'});
    const hold=button(pinned?'已固定':'固定','固定或收起',()=>pin('detail'),pinned?'cmd on':'cmd');
    const model=label(d.model||'','muted clip grow');
    model.title=Object.entries(d.models||{}).map(([k,v])=>k+' · '+v.calls+' 次 · '+fmt(v.tokens)+' tok').join('\n');
    box.append(row('bodytitle',el('strong','','Token 透视'),model,row('actions',hold,ref,dismiss)));
    const turns=d.turns||[], idx=turn==null ? turns.length-1 : Math.min(turn,turns.length-1);
    const item=turns[idx];
    if (!item || !d.total) box.append(el('div','empty',d.message||'等待本地用量记录…'));
    else {
      function jump(i){turn=i>=turns.length-1?null:Math.max(0,i);render();position()}
      const prev=button('‹','上一轮',()=>jump(idx-1),'arrow'),next=button('›','下一轮',()=>jump(idx+1),'arrow');
      prev.disabled=!idx;next.disabled=idx===turns.length-1;
      const controls=row('actions',prev,button((idx+1)+'/'+turns.length,'回到最新一轮',()=>jump(turns.length-1),'on'),next);
      const detail=[item.calls+' 次请求',item.model!==d.model?item.model:'',item.state,item.ttft!=null?'首字 '+(item.ttft/1000).toFixed(2)+'s':''].filter(Boolean).join(' · ');
      box.append(row('compare',card('会话累计',d.total,d.partial?'含早期用量 · 仅列可见轮次':'含缓存读取 · '+turns.length+' 轮对话',
        label((d.partial?'可见 ':'')+d.calls+' 次请求','muted'),d.cost),card('第 '+(idx+1)+' 轮',item.usage,detail,controls,item.cost)));
      if(codex && d.cost) priceGuide(d);
      const ratio = d.limit>0 && d.used!=null ? d.used/d.limit : null;
      box.append(row('split',el('strong','','上下文占用 '+pct(ratio)),label(small(d.used)+' / '+small(d.limit),'muted'),
        label(ratio==null?'上限未知':'余 '+small(Math.max(0,d.limit-d.used)))));
      const bar=row('bar'),legend=row('legend');
      const colors=['#4984df','#10aa95','#986bea','#efaa36'];
      const sum=d.parts?.reduce((s,v)=>s+v[1],0)||1;
      for (const [i,[name,val]] of (d.parts||[]).entries()) {
        const color=colors[i%colors.length], sw=el('i'), seg=el('span');
        sw.style.background=seg.style.background=color;
        seg.style.width=(Math.min(1,ratio||0)*100*val/sum)+'%';
        const part=label(name+' '+small(val));part.prepend(sw);part.title=fmt(val)+' tokens';
        bar.append(seg);legend.append(part);
      }
      legend.append(label(d.basis,'muted'));
      const hint=el('b','',ratio==null?'暂无容量快照':(ratio<.55?'空间充足':ratio<.78?'留意余量':'建议压缩')+' · 剩余 '+pct(Math.max(0,1-ratio)));
      hint.style.color=ratio==null?'var(--dim)':ratio<.55?'var(--ok)':ratio<.78?'var(--mid)':'var(--low)';
      const copy=button('复制 /compact','仅复制，不发送',async()=>{
        try {await navigator.clipboard.writeText('/compact');copy.textContent='已复制'}
        catch {copy.textContent='请手动输入 /compact'}
      },'cmd copy');
      box.append(bar,legend,row('status',hint,copy));
    }
    const foot=row('foot');
    if (codex && d.recent?.length) {
      const pick=el('select');pick.setAttribute('aria-label','选择会话');
      for(const t of [{id:'',name:'跟随会话'},...d.recent]){
        const opt=el('option','',t.name);opt.value=t.id;pick.append(opt);
      }
      pick.value=manual;
      pick.onchange=()=>{manual=pick.value;turn=null;pinned=true;force=true;data=null;paint()};
      foot.append(pick);
    }
    const name=label(d.name||d.source||host,'grow clip');name.title=d.name||'';
    foot.append(name);
    if(d.compactions)foot.append(label('已压缩 '+d.compactions+' 次'));
    if (d.groups?.length)foot.append(label(d.groups.map(g=>g.label+' 余 '+pct(g.left)).join(' · ')));
    box.append(foot);
  }
  function destroy(){
    clearInterval(refreshTimer);abort.abort();close();mount.remove();delete globalThis[key];
  }
  // A lost bridge never leaves stale values permanently attached.
  refreshTimer=setInterval(()=>{if(Date.now()-lastTick>45000)destroy()},10000);
  paint();
  globalThis[key]={
    query(){lastTick=Date.now();return sync()},
    update(req,d){
      if (!mount.isConnected || req.manual!==manual || (!manual && active(lastRoot)!==req.id)) return false;
      if(data?.id!==d.id){turn=null;ratesOpen=false}
      data=d;paint();return true;
    },
    destroy
  };
  return true;
})
