'use strict';
const fs=require('fs');
const crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const dataDir=process.env.ARCH_DATA_DIR||'/srv/arch-remote/console/data';
const db=new DatabaseSync(dataDir+'/arch-console.db');
db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
const uid=p=>`${p}_${crypto.randomBytes(12).toString('hex')}`;
const now=()=>new Date().toISOString();
function hashPassword(password){const salt=crypto.randomBytes(16);const key=crypto.scryptSync(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024});return `scrypt$16384$8$1$${salt.toString('base64url')}$${key.toString('base64url')}`;}
const suffix=crypto.randomBytes(4).toString('hex');const username='audit_'+suffix;const password='AuditTest!9aA2026';
const id=uid('usr');const t=now();db.prepare("INSERT INTO users(id,username,email,password_hash,role,status,force_password_change,created_at,updated_at) VALUES(?,?,?,?,'user','active',0,?,?)").run(id,username,null,hashPassword(password),t,t);
const base=process.env.ARCH_TEST_BASE||'http://127.0.0.1:8090';const localBase=base.startsWith('http://127.0.0.1');const headers={'Origin':localBase?'http://127.0.0.1:8090':'https://mlcia.cn:9443',...(localBase?{'Host':'127.0.0.1:8090'}:{}),'X-Forwarded-Proto':'https','Content-Type':'application/json','Accept':'application/json'};
async function api(method,path,body,cookie,csrf){const h={...headers};if(cookie)h.Cookie=cookie;if(csrf)h['X-CSRF-Token']=csrf;const r=await fetch(base+path,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});const text=await r.text();let json=null;try{json=JSON.parse(text)}catch{};return {r,json,text};}
(async()=>{
try{
 const login=await api('POST','/api/auth/login',{identity:username,password,client:'web'});
 if(!login.r.ok)throw new Error('login '+login.r.status+' '+login.text);
 const cookie=(login.r.headers.getSetCookie()||[]).find(x=>x.startsWith('arch_session=')).split(';')[0];const csrf=login.json.csrfToken;
 const reg=await api('POST','/api/devices/register',{name:'Audit Device',hostname:'AUDIT-PC',os:'Windows 11',appVersion:'audit',capabilities:['heartbeat','pairing']},cookie,csrf);
 if(!reg.r.ok)throw new Error('register '+reg.r.status+' '+reg.text);
 const deviceId=reg.json.device.id;const deviceSecret=reg.json.deviceSecret;console.log('registered',deviceId,'group',reg.json.device.remoteReady);
 const hb=await fetch(base+'/api/agent/heartbeat',{method:'POST',headers:{...(localBase?{'Host':'127.0.0.1:8090'}:{}),'X-Forwarded-Proto':'https','Authorization':'Bearer '+deviceSecret,'Content-Type':'application/json'},body:JSON.stringify({latencyMs:20,uploadKbps:1000,downloadKbps:1000,appVersion:'audit',meshNodeId:'node//audit_device_node_1234567890'})}); if(!hb.ok)throw new Error('heartbeat '+hb.status+' '+await hb.text());
 const agentResponse=await fetch(base+'/api/devices/'+deviceId+'/remote-agent',{headers:{...(localBase?{Host:'127.0.0.1:8090',Origin:'http://127.0.0.1:8090'}:{Origin:'https://mlcia.cn:9443'}),'X-Forwarded-Proto':'https',Cookie:cookie,'X-CSRF-Token':csrf}}); const agentBytes=Buffer.from(await agentResponse.arrayBuffer()); if(!agentResponse.ok||agentBytes.length<1024||!agentResponse.headers.get('x-arch-sha256'))throw new Error('agent '+agentResponse.status+' '+agentBytes.length); console.log('agent-download-ok',agentBytes.length);
 const remote=await api('POST',`/api/devices/${deviceId}/remote-session`,{allowFiles:false,viewOnly:false},cookie,csrf);
 if(!remote.r.ok)throw new Error('remote '+remote.r.status+' '+remote.text);
 console.log('remote-created',remote.json.sessionId);
 const u=new URL(remote.json.url);const handoff=await fetch(localBase?'http://127.0.0.1:8090'+u.pathname+u.search:u.href,{headers:localBase?{'Host':'rd.mlcia.cn:9443','X-Forwarded-Proto':'https'}:{'X-Forwarded-Proto':'https'},redirect:'manual'});
 const sc=handoff.headers.getSetCookie()||[];if(handoff.status!==303||!sc.some(x=>/^xid=/.test(x)))throw new Error('handoff '+handoff.status+' cookies='+sc.length);
 console.log('handoff-ok',handoff.status,sc.length);
 const close=await api('POST',`/api/remote-sessions/${remote.json.sessionId}/close`,{},cookie,csrf);if(!close.r.ok)throw new Error('close '+close.r.status+' '+close.text);
 const del=await api('DELETE',`/api/devices/${deviceId}`,undefined,cookie,csrf);if(!del.r.ok)throw new Error('delete '+del.r.status+' '+del.text);
 console.log('cleanup-ok');
} finally {db.prepare('DELETE FROM users WHERE id=?').run(id);db.close();}
})().catch(e=>{console.error(e.stack||e);process.exit(1)});
