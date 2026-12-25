import {spawn} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {Inline,privatePipe,validCodexPage} from '../ui/bridge.mjs';
import {fromCodex} from '../ui/data.mjs';

// A private parent/child pipe only. No TCP listener, no probing other applications.
const app='/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
const reader=fileURLToPath(new URL('../../MacOS/TokenPill',import.meta.url));
// Use the existing desktop profile. An explicitly isolated test profile must
// also reach Chromium before the application handles its single-instance lock.
const profile=process.env.CODEX_ELECTRON_USER_DATA_PATH?.trim() || join(homedir(),'Library','Application Support','Codex');
const child=spawn(app,['--remote-debugging-pipe','--user-data-dir='+profile],{
  stdio:['ignore','ignore','ignore','pipe','pipe']
});
child.on('error',()=>process.exit(1));
child.on('exit',()=>process.exit(0));
const conn=privatePipe(child);
const sessions=new Map();
let paused=false;

function makeReader(){
  const proc=spawn(reader,['--bridge'],{stdio:['pipe','pipe','ignore']});
  const pending=[];
  let stopped=false;
  function stop(){
    stopped=true;
    proc.stdin.end();
    while(pending.length)pending.shift().reject(new Error('no usage'));
  }
  proc.once('exit',stop);
  proc.once('error',stop);
  proc.stdin.on('error',stop);
  createInterface({input:proc.stdout}).on('line',line=>{
    const p=pending.shift();
    if(!p)return;
    try {p.resolve(fromCodex(JSON.parse(line)))}catch(e){p.reject(e)}
  });
  return {stop,read(req){
    return new Promise((resolve,reject)=>{
      if(stopped)return reject(new Error('reader unavailable'));
      pending.push({resolve,reject});
      proc.stdin.write(JSON.stringify(req)+'\n');
    })
  }};
}
async function detach(id) {
  const item=sessions.get(id);
  if(!item)return;
  sessions.delete(id);
  item.usage.stop();
  await item.view.destroy();
  await conn.send('Target.detachFromTarget',{sessionId:item.sessionId}).catch(()=>{});
}
async function scan() {
  if (conn.closed) return;
  const {targetInfos}=await conn.send('Target.getTargets');
  const targets=targetInfos.filter(t=>t.type==='page' && validCodexPage(t.url));
  for (const id of [...sessions.keys()]) {
    if (paused || !targets.some(t=>t.targetId===id))await detach(id);
  }
  if(paused)return;
  await Promise.all(targets.map(async ({targetId})=>{
    try {
      let item=sessions.get(targetId);
      if(!item) {
        const {sessionId}=await conn.send('Target.attachToTarget',{targetId,flatten:true});
        const usage=makeReader();
        const send=(m,p)=>conn.send(m,p,sessionId);
        item={sessionId,usage,view:new Inline(send,'codex',validCodexPage,usage.read)};
        sessions.set(targetId,item);
      }
      await item.view.tick();
    } catch { await detach(targetId) }
  }));
}
createInterface({input:process.stdin}).on('line',line=>{paused=line==='hide'});
async function loop(){
  try {await scan()} catch {}
  setTimeout(loop,1300);
}
loop();
