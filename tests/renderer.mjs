// Isolated smoke test. Start a disposable, logged-out profile only, never attach to another process.
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {privatePipe,Inline,validCodexPage} from '../plugins/codex-token-pill/skills/token-pill/ui/bridge.mjs';
import {fromCodex,fromAgy} from '../plugins/codex-token-pill/skills/token-pill/ui/data.mjs';

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'tokenpill-ui-'));
fs.mkdirSync(temp+'/codex');
const child=spawn('/Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
  ['--user-data-dir='+temp+'/profile','--remote-debugging-pipe','--no-first-run','--start-minimized'],
  {env:{HOME:os.homedir(),USER:process.env.USER,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:os.tmpdir(),CODEX_HOME:temp+'/codex',CODEX_ELECTRON_USER_DATA_PATH:temp+'/profile'},
    stdio:['ignore','ignore','ignore','pipe','pipe']});
const conn=privatePipe(child);
const uuid='12345678-1234-1234-1234-123456789abc';
const usage={input:180364,cached:139094,output:2436,reasoning:1110,total:182800};
const turns=Array.from({length:6},(_,i)=>({usage:{...usage,total:182800+i,input:180364+i},state:'已完成',ttft:3140,calls:6,model:'Codex'}));
const demo={calls:31,turns,model:'Codex',total:{input:1502435,cached:1389042,output:16471,reasoning:5400,total:1518906},limit:258400,last:{input:66600,cached:53000,output:1712,total:68312}};
const model='gpt-6.3-astra';
const costFor=u=>({usd:((u.input-u.cached)*8+u.cached*.4+u.output*40)/1e6,pricedTokens:u.total,unpricedCalls:0});
const cost=costFor(demo.total);
const codex=fromCodex({report:{...demo,model,cost,rateDate:'2026-12-25',
  models:{[model]:{rate:{input:8,cached:.4,output:40},cost,calls:demo.calls,tokens:demo.total.total}},
  turns:turns.map(t=>({...t,model,cost:costFor(t.usage)})),quotas:[{minutes:10080,usedPercent:32}]},id:uuid,name:'示例会话',recent:[{id:uuid,name:'示例会话'}]});
const agy=fromAgy({...demo,used:68312,turns:turns.map(x=>({...x,model:'Gemini'})),contextBreakdown:{source:'exact',items:[{label:'对话与工具历史',tokens:42400},{label:'系统指令',tokens:7500},{label:'技能',tokens:7412},{label:'工具',tokens:11000}]},model:'Gemini',id:uuid,name:'示例会话',quotaSummary:{
  gemini:{fiveHour:{remainingFraction:.88},weekly:{remainingFraction:.76}},
  claude:{fiveHour:{remainingFraction:.60},weekly:{remainingFraction:.24}}}});
async function run(){
  let target;
  for(let i=0;i<45&&!target;i++){
    await delay(500);
    target=(await conn.send('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&validCodexPage(t.url));
  }
  assert(target,'no isolated app page');
  const {sessionId}=await conn.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});
  const send=(m,p)=>conn.send(m,p,sessionId);
  await delay(1350);
  const {frameTree:{frame}}=await send('Page.getFrameTree');
  assert(validCodexPage(frame.url));
  const {executionContextId}=await send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'token-pill-inline-v2'});
  const evaluate=async expression=>{
    const r=await send('Runtime.evaluate',{contextId:executionContextId,expression,returnByValue:true});
    if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  };
  await evaluate('window.originalAttach=Element.prototype.attachShadow;Element.prototype.attachShadow=function(options){const s=originalAttach.call(this,options); if(this.id==="token-pill-inline-v2") window.ui=s;return s};true');
  for(const host of ['codex','agy']){
    const fixture=host==='codex'?
      '<div data-codex-composer-root data-composer-placement="thread"><div data-above-composer-conversation-id="'+uuid+'"></div><div data-composer-footer-responsive class="txrow"><div data-composer-leading-controls><div data-composer-model-picker><button type="button">＋　　模型 ⌄</button></div></div><div data-composer-trailing-controls><div class="txgroup"><button type="button">默认权限 ⌄</button><button type="button">↑</button></div></div></div></div>':
      '<div data-cascade-id="'+uuid+'" class="agy-composer-footer txrow"><button type="button" style="margin-right:auto">＋　　Gemini ⌄</button><button type="button" data-testid="permissions-selector-trigger">极速 ⌄</button><button type="button" data-testid="input-send-button">↑</button></div>';
    await evaluate('document.getElementById("txfixture")?.remove();window.fixture=document.createElement("section");fixture.id="txfixture";fixture.style.cssText="position:fixed;inset:0;background:#f5f6f8;z-index:2147483646;padding:410px 20px 0;color:#384249";fixture.innerHTML='+JSON.stringify('<style>#txfixture .txrow,#txfixture .txgroup{display:flex;align-items:center;gap:10px} #txfixture .txrow{justify-content:space-between;width:680px} #txfixture button{font:12px/17px -apple-system,sans-serif;color:#555;background:none;border:0;padding:1px} #txfixture form{background:white;border:1px solid #ddd;border-radius:16px;width:714px;padding:16px;box-shadow:0 4px 14px #1c2e3f0a} #txfixture p{font:14px/1.5 -apple-system;color:#939caa;margin:0 0 24px}</style><form><p>输入消息…</p>'+fixture+'</form>')+';document.body.prepend(fixture);window.sent=0;fixture.querySelector("form").onsubmit=(e)=>{sent++;e.preventDefault()};true');
    const view=new Inline(send,host,validCodexPage,r=>{assert.equal(r.id,uuid);return host==='codex'?codex:agy});
    await view.tick();
    const check=await evaluate('window.sel=s=>ui.querySelector(s);window.rect=e=>e.getBoundingClientRect();window.center=e=>rect(e).top+rect(e).height/2;window.cx=e=>rect(e).left+rect(e).width/2;window.txt=e=>{const r=document.createRange();r.selectNodeContents(e.firstChild);return center(r)};({count:fixture.querySelectorAll("#token-pill-inline-v2").length,orbs:ui.querySelectorAll(".orb").length,arcs:ui.querySelectorAll("[stroke-dasharray]").length,verticalTextDelta:Math.abs(txt(sel(".amount"))-txt(fixture.querySelector(".txrow button"))),horizontalDelta:Math.abs(cx(sel(".line"))-cx(fixture.querySelector(".txrow"))),height:rect(sel(".tokens")).height,width:rect(sel(".tokens")).width,text:sel(".tokens").textContent})');
    console.log(host,check);
    assert.equal(check.count,1);assert.equal(check.orbs,host==='codex'?1:2);assert.equal(check.arcs,host==='codex'?1:4);
    assert(check.verticalTextDelta<=1 && check.horizontalDelta<0.1 && check.height<=22 && check.text.includes('1.52M'));
    await evaluate('sel(".tokens").dispatchEvent(new MouseEvent("mouseenter"));true');
    assert(await evaluate('sel(".box").matches(":popover-open")'));
    await evaluate('sel(".tokens").click();sel(".stat:last-child .arrow").click();true');
    assert.equal(await evaluate('sel(".stat:last-child strong").textContent'),'第 5 轮');
    assert(await evaluate('sel(".box").getBoundingClientRect().width<=460'));
    if(host==='codex') {
      assert(check.text.includes('≈$2.12'));
      assert.equal(await evaluate('sel(".estimate b").textContent'),'$2.12');
      assert.equal(await evaluate('sel(".stat:last-child .estimate b").textContent'),'$0.48');
      await evaluate('sel(".guide .cmd").click();true');
      assert.deepEqual(await evaluate('[...sel(".rates").querySelectorAll("td")].map(e=>e.textContent)'),
        [model,'8','0.4','40','$2.12']);
      await evaluate('sel(".guide .cmd").click();true');
    } else {
      assert(!check.text.includes('$') && await evaluate('!sel(".estimate") && !sel(".guide")'));
    }
    const popDelta = await evaluate('Math.abs(cx(sel(".box"))-cx(sel(".line")))');
    console.log('panel center offset',popDelta);
    assert(popDelta<0.1);
    if(process.argv[2]){
      await delay(250);
      const {data}=await send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:754,height:548,scale:0.8}});
      fs.writeFileSync(path.join(process.argv[2],host+'.png'),Buffer.from(data,'base64'));
    }
    if (host==='codex') {
      const saved=codex.turns[4].cost;
      codex.cost={usd:0.000001,pricedTokens:1,unpricedCalls:1};
      codex.turns[4].cost={pricedTokens:0,unpricedCalls:1};
      await view.tick();
      assert(await evaluate('sel(".tokens").textContent.includes("部分 <$0.0001")'));
      assert.equal(await evaluate('sel(".stat:last-child .estimate b").textContent'),'未计价');
      codex.cost=cost;
      codex.turns[4].cost=saved;
      await view.tick();
    }
    await evaluate('sel(".tokens").click();sel(".orb").dispatchEvent(new MouseEvent("mouseenter"));true');
    assert(await evaluate('sel(".box").textContent.includes("剩余额度")'));
    assert(await evaluate('Math.abs(cx(sel(".box"))-cx(sel(".orb")))<0.1'));
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));fixture.querySelector(".txrow").style.width="390px";true');
    await view.tick();
    assert(await evaluate('sel(".box").hidden && sel(".line").dataset.fit==="2" && sent===0'));
    await evaluate('document.getElementById("token-pill-inline-v2").remove(); true');
    await view.tick();
    assert.equal(await evaluate('fixture.querySelectorAll("#token-pill-inline-v2").length'),1);
    await view.destroy();
    assert.equal(await evaluate('fixture.querySelectorAll("#token-pill-inline-v2").length'),0);
  }
  console.log('PASS · two footer fixtures, no submit, hover, pin, previous turn, quota, resize, remount, detach');
}
try{await run()}finally{
  if(child.exitCode==null && child.signalCode==null)child.kill('SIGTERM');
  const kill=setTimeout(()=>child.kill('SIGKILL'),4000);kill.unref();
  child.on('exit',()=>{try{fs.rmSync(temp,{recursive:true,force:true})}catch{}});
}
