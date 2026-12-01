import express from 'express';
import multer from 'multer';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seal, unseal, relative, destination, quote as q } from './lib/security.js';
import { connect, exec, sftp, call } from './lib/ssh.js';
import { paths, deployScript, rollbackScript } from './lib/deploy.js';

const base=path.dirname(fileURLToPath(import.meta.url));
const data=path.resolve(process.env.DOCKPORT_DATA || path.join(os.homedir(),'.dockport'));
await fs.mkdir(data,{recursive:true,mode:0o700});
const vaultFile=path.join(data,'vault.json');
let vault=null, passphrase=null, active=null, busy=false;
let uploadBusy=false, saveQueue=Promise.resolve();
const session=randomBytes(32).toString('hex');
const app=express(); app.disable('x-powered-by');
app.use((req,res,next)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"});
  const host=req.headers.host;
  if(!/^127\.0\.0\.1:\d+$/.test(host||'')) return res.status(403).json({error:'Access the app through 127.0.0.1.'});
  if(req.headers.origin && req.headers.origin!==`http://${host}`) return res.status(403).json({error:'Foreign origin denied'});
  if(req.method!=='GET' && req.headers['x-dockport']!=='1') return res.status(403).json({error:'Missing request header'});
  if(req.path==='/api/bootstrap') {res.cookie('dockport',session,{httpOnly:true,sameSite:'strict',path:'/'});return next();}
  if(req.path.startsWith('/api/') && !req.headers.cookie?.split(';').some(v=>v.trim()===`dockport=${session}`)) return res.status(401).json({error:'Reload the application'});
  next();
});
app.use(express.json({limit:'2mb'}));
async function save() {
  const encrypted=seal(vault,passphrase);
  const operation=saveQueue.then(async()=>{const tmp=vaultFile+'.tmp'; await fs.writeFile(tmp,encrypted,{mode:0o600}); await fs.rename(tmp,vaultFile);});
  saveQueue=operation.catch(()=>{});await operation;
}
function unlocked() { if(!vault) throw Error('Unlock your vault first'); }
function connected(req, requireExpected=false) {
  unlocked(); if(!active) throw Error('Connect to a host first');
  const expected=req?.headers['x-dockport-host'] || req?.query?.profile;
  if(requireExpected&&!expected)throw Error('Reload the workspace before deploying: the expected host is missing.');
  if(expected&&expected!==active.profile.id)throw Error('The connected host changed in another tab. Reload the workspace and review the destination.');
  return active;
}
async function exclusive(fn) {if(busy) throw Error('An operation is already in progress');busy=true;try{return await fn();}finally{busy=false;}}
app.get('/api/bootstrap',async(req,res)=>res.json({exists:await fs.access(vaultFile).then(()=>true,()=>false),unlocked:!!vault,connected:active?.profile.id||null,busy}));
let failures=0, nextUnlock=0;
app.post('/api/unlock',async(req,res)=>{
  if(Date.now()<nextUnlock) throw Error('Wait before trying to unlock again');
  const p=req.body.passphrase;
  if(typeof p!=='string'||p.length<12||p.length>1024) throw Error('Use a vault passphrase of 12–1024 characters');
  if(vault) throw Error('Vault already unlocked');
  try {vault=await fs.readFile(vaultFile,'utf8').then(v=>unseal(v,p),e=>{if(e.code==='ENOENT') return {profiles:[],jobs:[],destinations:{}};throw e;});}
  catch {failures++; nextUnlock=Date.now()+Math.min(failures*1000,30000);throw Error('Cannot unlock vault. Check your passphrase.');}
  passphrase=p; await save(); failures=0;res.json({ok:true});
});
app.post('/api/lock',async(req,res)=>{if(busy||uploadBusy) throw Error('Wait for the current operation');await saveQueue;active?.client.end();active=null;vault=null;passphrase=null;res.json({ok:true});});
app.get('/api/profiles',(req,res)=>{unlocked();res.json(vault.profiles.map(({password,privateKey,passphrase,...p})=>p));});
app.post('/api/profiles',async(req,res)=>{
  unlocked();if(busy) throw Error('Wait for the current operation');
  const p=req.body;
  if(typeof p.host!=='string'||!/^[A-Za-z0-9.:-]{1,253}$/.test(p.host)||typeof p.username!=='string'||!p.username||p.username.length>128) throw Error('Enter a valid host and username');
  if(!Number.isInteger(Number(p.port||22))||Number(p.port||22)<1||Number(p.port||22)>65535) throw Error('Invalid port');
  if(p.fingerprint&&!/^SHA256:[A-Za-z0-9+/]{43}$/.test(p.fingerprint)) throw Error('Invalid SHA256 fingerprint');
  const profile={id:randomUUID(),name:String(p.name||p.host).slice(0,100),host:p.host,port:Number(p.port||22),username:p.username,password:String(p.password||''),privateKey:String(p.privateKey||''),passphrase:String(p.passphrase||''),fingerprint:String(p.fingerprint||'')};
  vault.profiles.push(profile);await save();res.json({id:profile.id});
});
app.post('/api/connect',async(req,res)=>exclusive(async()=>{
  if(uploadBusy)throw Error('Wait for the current upload');
  unlocked();const p=vault.profiles.find(p=>p.id===req.body.id);if(!p) throw Error('Unknown profile');
  // A pin can only be changed explicitly from the GUI, never by auto trust.
  if(req.body.fingerprint){if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(req.body.fingerprint)) throw Error('Invalid fingerprint');p.fingerprint=req.body.fingerprint;await save();}
  const client=await connect(p);active?.client.end();active={client,profile:p};client.on('close',()=>{if(active?.client===client) active=null;});res.json({ok:true});
}));
app.get('/api/browse',async(req,res)=>{
  const {client}=connected(req),s=await sftp(client);try{
    const dir=String(req.query.path||'/');if(!dir.startsWith('/')||dir.includes('\0')) throw Error('Invalid path');
    const list=await call(s,'readdir',dir);res.json(list.map(f=>({name:f.filename,directory:(f.attrs.mode&0o170000)===0o040000,symlink:(f.attrs.mode&0o170000)===0o120000,size:f.attrs.size,modified:f.attrs.mtime})).sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name)));
  }finally{s.end();}
});
app.get('/api/download',async(req,res)=>{
  const {client}=connected(req),s=await sftp(client);const target=String(req.query.path||'');if(!target.startsWith('/')||target.includes('\0')) {s.end();throw Error('Invalid path');}
  const stat=await call(s,'stat',target);if((stat.mode&0o170000)!==0o100000) {s.end();throw Error('Select a regular file');}
  res.attachment(path.posix.basename(target));const stream=s.createReadStream(target);stream.on('error',e=>res.destroy(e));res.on('close',()=>{stream.destroy();s.end();});stream.pipe(res);
});
app.get('/api/containers',async(req,res)=>{
  const {client}=connected(req);const out=await exec(client,"docker ps -a --no-trunc --format '{{json .}}'");res.json(out.trim()?out.trim().split('\n').map(JSON.parse):[]);
});
app.get('/api/state',(req,res)=>{const a=connected(req);res.json({jobs:vault.jobs.filter(j=>j.profile===a.profile.id),destinations:vault.destinations,busy});});

const uploadDir=path.join(data,'uploads');await fs.mkdir(uploadDir,{recursive:true,mode:0o700});
const storage={
  _handleFile(req,file,done){const target=path.join(uploadDir,randomUUID());let size=0;const meter=new Transform({transform(chunk,encoding,callback){size+=chunk.length;req.uploadBytes=(req.uploadBytes||0)+chunk.length;callback(req.uploadBytes>512*1024*1024?Error('Upload exceeds 512 MB total'):null,chunk);}});pipeline(file.stream,meter,createWriteStream(target,{mode:0o600})).then(()=>done(null,{path:target,size}),async e=>{await fs.rm(target,{force:true});done(e);});},
  _removeFile(req,file,done){fs.rm(file.path,{force:true}).then(()=>done(),done);}
};
const upload=multer({storage,limits:{files:2000,fileSize:100*1024*1024,fields:5,fieldSize:1024*1024}});
async function uploadFiles(req,res,next){try{connected(req,true);if(busy||uploadBusy)throw Error('Another upload or operation is running');uploadBusy=true;upload.array('files',2000)(req,res,async error=>{if(error){uploadBusy=false;await Promise.all((req.files||[]).map(f=>fs.rm(f.path,{force:true})));next(error);}else next();});}catch(e){next(e);}}
app.post('/api/deploy',uploadFiles,async(req,res)=>{
  try{await exclusive(async()=>{
    const {client,profile}=connected(req);const dest=destination(req.body.dest),container=String(req.body.container||'');
    if(!/^[a-f0-9]{64}$/.test(container)) throw Error('Select a container');
    if(req.body.confirm!=='BACKUP AND DEPLOY') throw Error('Deployment confirmation is required');
    const names=JSON.parse(req.body.paths||'[]');if(!req.files?.length||names.length!==req.files.length) throw Error('Select files or a folder');
    const clean=names.map(relative);if(new Set(clean).size!==clean.length) throw Error('Duplicate upload paths');
    for(const name of clean) if(clean.some(other=>name.startsWith(other+'/'))) throw Error('A file conflicts with a directory');
    const inspect=JSON.parse(await exec(client,`docker inspect ${q(container)}`))[0];
    if(!inspect.State.Running) throw Error('Container must be running');
    if(inspect.Mounts.some(m=>m.Destination==='/'||dest===m.Destination||dest.startsWith(m.Destination+'/')||m.Destination.startsWith(dest+'/'))) throw Error('Destination intersects a mount. Use a release-based deployment for mounted projects.');
    const home=await exec(client,'printf %s "$HOME"');if(!home.startsWith('/')||home.includes('\n'))throw Error('Cannot resolve remote home directory');
    const id=randomUUID();const job={id,recovery:home+'/.dockport-recovery/'+id,profile:profile.id,container,dest,files:clean.length,paths:clean,created:new Date().toISOString(),status:'preparing'};
    const p=paths(job.id,dest);vault.jobs.unshift(job);vault.destinations[profile.id+':'+container]=dest;await save();
    const s=await sftp(client);try{
      await exec(client,`set -eu; umask 077; mkdir ${q(p.root)}; mkdir ${q(p.root+'/payload')}; mkdir -p ${q(home+'/.dockport-recovery')}; mkdir ${q(job.recovery)}`);
      await call(s,'writeFile',job.recovery+'/manifest.json',JSON.stringify(job,null,2),{mode:0o600});
      for(let i=0;i<req.files.length;i++){
        const remote=p.root+'/payload/'+clean[i];await exec(client,`mkdir -p ${q(path.posix.dirname(remote))}`);await call(s,'fastPut',req.files[i].path,remote,{mode:0o644});
      }
      await call(s,'writeFile',job.recovery+'/deploy.sh',deployScript(job),{mode:0o700});
      await call(s,'writeFile',job.recovery+'/rollback.sh',rollbackScript(job),{mode:0o700});
      job.status='deploying';await save();
      // Detached process survives loss of SSH or closing the browser. Phase is persisted remotely.
      await exec(client,`nohup sh ${q(job.recovery+'/deploy.sh')} >${q(job.recovery+'/operation.log')} 2>&1 </dev/null &`);
    }catch(e){job.status='needs-attention';job.error=e.message;await save();throw e;}finally{s.end();}
    res.json(job);
  });}finally{uploadBusy=false;await Promise.all((req.files||[]).map(f=>fs.rm(f.path,{force:true})));}
});
app.post('/api/jobs/:id/refresh',async(req,res)=>{
  const {client,profile}=connected(req);const job=vault.jobs.find(j=>j.id===req.params.id&&j.profile===profile.id);if(!job) throw Error('Unknown deployment');const p=paths(job.id,job.dest);
  const recovery=job.recovery||p.root;
  const out=await exec(client,`if test -f ${q(recovery+'/phase')}; then cat ${q(recovery+'/phase')}; else printf 'preparing\\n'; fi; tail -c 8000 ${q(recovery+'/operation.log')} 2>/dev/null || true`);
  const [phase,...logs]=out.split('\n');job.status=phase;job.log=logs.join('\n');await save();res.json(job);
});
app.post('/api/jobs/:id/rollback',async(req,res)=>exclusive(async()=>{
  const {client,profile}=connected(req,true);const job=vault.jobs.find(j=>j.id===req.params.id&&j.profile===profile.id);if(!job) throw Error('Unknown deployment');
  if(req.body.confirm!=='ROLL BACK') throw Error('Confirm rollback');
  // Only the newest non-rolled-back transaction for a destination may be restored.
  const latest=vault.jobs.find(j=>j.profile===profile.id&&j.container===job.container&&j.dest===job.dest&&!['rolled-back','failed','preparing','needs-attention'].includes(j.status));
  if(latest?.id!==job.id) throw Error('Roll back newer deployments for this destination first');
  const p=paths(job.id,job.dest);await exec(client,`sh ${q((job.recovery||p.root)+'/rollback.sh')}`);job.status='rolled-back';await save();res.json(job);
}));
app.use(express.static(path.join(base,'public')));
app.use((error,req,res,next)=>{console.error(error.message);if(!res.headersSent)res.status(400).json({error:error.message,fingerprint:error.fingerprint});});
const port=Number(process.env.PORT||3210);
const server=app.listen(port,'127.0.0.1',()=>console.log(`sshdockercp: http://127.0.0.1:${port}\nEncrypted vault: ${vaultFile}`));
server.requestTimeout=30*60*1000;
