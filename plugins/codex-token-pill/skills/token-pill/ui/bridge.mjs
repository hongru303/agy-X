import fs from 'node:fs';
import {StringDecoder} from 'node:string_decoder';

const source=fs.readFileSync(new URL('./pill.js',import.meta.url),'utf8');
const css=fs.readFileSync(new URL('./pill.css',import.meta.url),'utf8');

// Chromium's local pipe and Antigravity's existing WebSocket speak the same protocol.
export class Connection {
  constructor(write) {
    this.write=write;
    this.next=0;
    this.pending=new Map();
  }
  receive(raw) {
    let m;
    try {m=JSON.parse(raw)} catch{return}
    const req=this.pending.get(m.id);
    if (!req) return;
    this.pending.delete(m.id);
    clearTimeout(req.timeout);
    if (m.error) req.reject(new Error(m.error.message));
    else req.resolve(m.result);
  }
  send(method,params={},sessionId) {
    if (this.closed) return Promise.reject(new Error('closed'));
    const id=++this.next;
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{this.pending.delete(id);reject(new Error('timeout: '+method))},5000);
      this.pending.set(id,{resolve,reject,timeout});
      this.write(JSON.stringify({id,method,params,sessionId}));
    });
  }
  close(){
    this.closed=true;
    for (const req of this.pending.values()){clearTimeout(req.timeout);req.reject(new Error('closed'))}
    this.pending.clear();
  }
}

export function privatePipe(child){
  const [, , , sink, source] = child.stdio;
  const conn=new Connection(s=>sink.write(s+'\0'));
  const decoder=new StringDecoder('utf8');
  let buf='';
  source.on('data',chunk=>{
    buf+=decoder.write(chunk);
    let i;
    while((i=buf.indexOf('\0'))>=0){conn.receive(buf.slice(0,i));buf=buf.slice(i+1)}
  });
  for(const stream of [sink,source]){
    stream.on('error',()=>conn.close());stream.on('close',()=>conn.close());
  }
  child.once('exit',()=>conn.close());
  return conn;
}

export function validCodexPage(url){
  try {
    const u=new URL(url);
    return u.protocol==='app:' && u.host==='-' && ['/','/index.html'].includes(u.pathname)
      && !u.username && !u.password;
  } catch { return false }
}
export class Inline {
  constructor(send,host,valid,read) {
    this.send=send;this.host=host;this.valid=valid;this.read=read;
  }
  async evaluate(expression) {
    const r=await this.send('Runtime.evaluate',{contextId:this.world,expression,
      returnByValue:true,silent:true,timeout:2500});
    if (r.exceptionDetails) throw new Error('renderer: '+r.exceptionDetails.text);
    return r.result.value;
  }
  async connect() {
    const {frameTree:{frame}}=await this.send('Page.getFrameTree');
    if(!this.valid(frame.url))throw new Error('wrong host');
    const world=await this.send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'token-pill-inline-v2'});
    this.world=world.executionContextId;
    if(!Number.isInteger(this.world))throw new Error('missing isolated world');
    await this.evaluate('('+source+')('+JSON.stringify(this.host)+','+JSON.stringify(css)+')');
    this.previous=null;
  }
  async tick() {
    if (this.busy || this.closed) return;
    this.busy=true;
    try {
      if (!this.world) await this.connect();
      const req=await this.evaluate('globalThis.__tokenPillV2?.query()');
      if (req===undefined) {this.world=null;return}
      if (!req) {this.previous=null;return}
      if (typeof req.id!=='string'||typeof req.manual!=='string'||!/^[a-f\d-]{0,80}$/i.test(req.id+req.manual)) return;
      let data;
      try { data=await this.read(req) }
      catch { data={message:'暂时无法读取用量，稍后重试',groups:[]} }
      if(this.closed)return;
      const json=JSON.stringify(data);
      if(this.previous!==json || req.force || this.lastId!==req.id || this.manual!==req.manual) {
        const ok=await this.evaluate('globalThis.__tokenPillV2?.update('+JSON.stringify(req)+','+json+')');
        if(ok){this.previous=json;this.lastId=req.id;this.manual=req.manual}
      }
    } catch (error) {
      this.world=null;
      throw error;
    } finally {this.busy=false}
  }
  async destroy(){
    this.closed=true;
    if(this.world) await this.evaluate('globalThis.__tokenPillV2?.destroy()').catch(()=>{});
  }
}
