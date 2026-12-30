import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'openwa-http-test-'));
const password=randomBytes(24).toString('hex');
const env={...process.env,OPENWA_STATE_DIR:dir,ADMIN_PASSWORD:password,WHATSAPP_PROVIDER:'baileys'};
async function portNumber(){
  const s=net.createServer();
  await new Promise((resolve,reject)=>s.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;
}
async function boot(mode,dev){
  const port=await portNumber();
  const child=spawn(process.execPath,['src/index.js'],{env:{...env,NODE_ENV:mode,DEV_MODE:dev,PORT:String(port)},stdio:'ignore'});
  const base='http://127.0.0.1:'+port;
  async function req(endpoint,method='GET',body,token,key){
    return fetch(base+endpoint,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(key?{'x-api-key':key}:{})},...(body?{body:JSON.stringify(body)}:{})});
  }
  for(let i=0;i<60;i++){
    if(child.exitCode!==null) throw new Error('Gateway exited');
    try{if((await req('/health')).ok)return {child,req};}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  child.kill();throw new Error('Gateway did not start');
}
async function stop(child){if(child.exitCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill();await exit;}}
async function createApp(req){
  const auth=await req('/api/admin/auth/login','POST',{password});assert.equal(auth.status,200);const {token}=await auth.json();
  const response=await req('/api/admin/apps','POST',{name:'Nexora QA',slug:'nexora-qa-'+Date.now()},token);
  assert.equal(response.status,201);const {app,apiKey}=await response.json();return {app,apiKey,token};
}
test('simulated HTTP flow protects admin, key, and concurrent resend; no raw OTP',async()=>{
  const {child,req}=await boot('test','true');
  try{
    assert.equal((await req('/api/admin/overview')).status,401);
    const {app,apiKey,token}=await createApp(req);
    const url='/api/v1/apps/'+app.slug+'/send-otp';
    assert.equal((await req(url,'POST',{phone:'12025550123'})).status,401);
    const attempts=await Promise.all(Array.from({length:5},()=>req(url,'POST',{phone:'12025550123'},null,apiKey)));
    assert.deepEqual(attempts.map(r=>r.status).sort((a,b)=>a-b),[200,429,429,429,429]);
    const data=await attempts.find(r=>r.status===200).json();assert.equal(data.messageId,'dev-mode');assert.ok(!Object.hasOwn(data,'otp'));
    assert.equal((await req('/api/v1/apps/'+app.slug+'/verify-otp','POST',{phone:'12025550124',otp:'847295'},null,apiKey)).status,400);
    assert.equal((await req('/api/admin/apps/'+app.id,'DELETE',null,token)).status,200);
  }finally{await stop(child)}
});
test('production rejects simulated sends and empty password at boot',()=>{
  for(const extra of [{DEV_MODE:'true'},{DEV_MODE:'false',ADMIN_PASSWORD:''}]){
    const p=spawnSync(process.execPath,['src/index.js'],{env:{...env,NODE_ENV:'production',...extra},encoding:'utf8',timeout:10000});
    assert.equal(p.status,1);assert.match(p.stderr,/DEV_MODE cannot|ADMIN_PASSWORD/);
  }
});
test('real Baileys mode without paired sender reports not ready and fails send',async()=>{
  const {child,req}=await boot('production','false');
  try{
    const health=await (await req('/health')).json();
    assert.equal(health.provider,'baileys');assert.equal(health.whatsappReady,false);
    const {app,apiKey,token}=await createApp(req);
    const result=await req('/api/v1/apps/'+app.slug+'/send-otp','POST',{phone:'12025550129'},null,apiKey);
    assert.equal(result.status,502);
    assert.equal((await result.json()).ok,false);
    assert.equal((await req('/api/admin/apps/'+app.id,'DELETE',null,token)).status,200);
  }finally{await stop(child)}
});
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
