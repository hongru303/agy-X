// Adapted from agy-X 61edba4. Only attach to the existing local Antigravity session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Connection, Inline} from '../../plugins/codex-token-pill/skills/token-pill/ui/bridge.mjs';
import {fromAgy} from '../../plugins/codex-token-pill/skills/token-pill/ui/data.mjs';
import {readAgy} from './usage.mjs';

const __filename=fileURLToPath(import.meta.url);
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


const sessions = new Map();
function openPage(t) {
  const socket = new WebSocket(t.webSocketDebuggerUrl);
  const conn = new Connection(line => socket.send(line));
  const view = new Inline((method,params)=>conn.send(method,params),'agy',
    url=>isEligiblePageTarget({...t,url}),async request=>fromAgy(await readAgy(request)));
  const cleanup=()=>{conn.close();if(sessions.get(t.id)?.socket===socket)sessions.delete(t.id)};
  socket.addEventListener('message',m=>conn.receive(String(m.data)));
  socket.addEventListener('error',cleanup);
  socket.addEventListener('close',cleanup);
  socket.addEventListener('open',()=>view.tick().catch(()=>socket.close()));
  sessions.set(t.id,{socket,view});
}
async function scan(){
  const port=readActiveCdpPort();
  const res=await fetch('http://127.0.0.1:'+port+'/json/list',{redirect:'error',signal:AbortSignal.timeout(1800)});
  if(!res.ok)return;
  const active=new Set();
  for(const t of await res.json()){
    if(!isEligiblePageTarget(t))continue;
    const endpoint=new URL(t.webSocketDebuggerUrl);
    if(endpoint.protocol!=='ws:'||!['127.0.0.1','localhost'].includes(endpoint.hostname)||+endpoint.port!==port)continue;
    active.add(t.id);
    const current=sessions.get(t.id);
    if(!current)openPage(t);
    else if(current.socket.readyState===1)current.view.tick().catch(()=>current.socket.close());
  }
  for(const [id,item] of sessions)if(!active.has(id))item.socket.close();
}
async function shutdown(){
  await Promise.all([...sessions.values()].map(async s=>{await s.view.destroy();s.socket.close()}));
  process.exit(0);
}
process.once('SIGTERM',shutdown);
process.once('SIGINT',shutdown);
async function loop(){
  try { await scan() } catch { /* Antigravity can start its sidecar before the renderer is ready. */ }
  setTimeout(loop,2600);
}
loop();
