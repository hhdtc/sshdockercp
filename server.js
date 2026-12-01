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
import { createRequire } from 'node:module';
import { seal, unseal, relative, destination, quote as q } from './lib/security.js';
import { connect, exec, sftp, call } from './lib/ssh.js';
import { paths, deployScript, rollbackScript } from './lib/deploy.js';
import { containerDirectoryCommand, containerDirectoryPath, directorySelectionError, intersectsMount } from './lib/container-directories.js';
import { remoteFilePath, remoteFileName, requireMissing, uploadRemoteFile } from './lib/sftp-files.js';
import { installTerminal } from './lib/terminal.js';

const base=path.dirname(fileURLToPath(import.meta.url));
const data=path.resolve(process.env.DOCKPORT_DATA || path.join(os.homedir(),'.dockport'));
await fs.mkdir(data,{recursive:true,mode:0o700});
const vaultFile=path.join(data,'vault.json');
let vault=null, passphrase=null, active=null, busy=false;
let uploadBusy=false, saveQueue=Promise.resolve();
const session=randomBytes(32).toString('hex');
const loopbackHost = host => /^127\.0\.0\.1:\d+$/.test(host || '');
const hasSession = headers => headers.cookie?.split(';').some(value => value.trim() === `dockport=${session}`);
const app=express(); app.disable('x-powered-by');
app.use((req,res,next)=>{
  const host=req.headers.host;
  if(!loopbackHost(host)) return res.status(403).json({error:'Access the app through 127.0.0.1.'});
  const nonce = randomBytes(16).toString('base64');
  res.locals.styleNonce = nonce;
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'self'; style-src 'self' 'nonce-${nonce}'; script-src 'self'; connect-src 'self' ws://${host}; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
  });
  if(req.headers.origin && req.headers.origin!==`http://${host}`) return res.status(403).json({error:'Foreign origin denied'});
  if(req.method!=='GET' && req.headers['x-dockport']!=='1') return res.status(403).json({error:'Missing request header'});
  if(req.path==='/api/bootstrap') {res.cookie('dockport',session,{httpOnly:true,sameSite:'strict',path:'/'});return next();}
  if(req.path.startsWith('/api/') && !hasSession(req.headers)) return res.status(401).json({error:'Reload the application'});
  next();
});
app.use(express.json({limit:'2mb'}));
async function save(update = current => current) {
  const operation = saveQueue.then(async () => {
    const next = update(vault);
    const tmp = vaultFile + '.tmp';
    await fs.writeFile(tmp, seal(next, passphrase), { mode: 0o600 });
    await fs.rename(tmp, vaultFile);
    vault = next;
  });
  saveQueue=operation.catch(()=>{});await operation;
}
function unlocked() { if(!vault) throw Error('Unlock your vault first'); }
function connected(req, requireExpected=false) {
  unlocked(); if(!active) throw Error('Connect to a host first');
  const expected=req?.headers['x-dockport-host'] || req?.query?.profile;
  if(requireExpected&&!expected)throw Error('Reload the workspace: the expected host is missing.');
  if(expected&&expected!==active.profile.id)throw Error('The connected host changed in another tab. Reload the workspace and review the destination.');
  return active;
}
async function exclusive(fn) {if(busy) throw Error('An operation is already in progress');busy=true;try{return await fn();}finally{busy=false;}}
app.get('/api/bootstrap',async(req,res)=>res.json({exists:await fs.access(vaultFile).then(()=>true,()=>false),unlocked:!!vault,connected:active?.profile.id||null,busy:busy||uploadBusy}));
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
app.post('/api/lock',async(req,res)=>exclusive(async()=>{
  if(uploadBusy) throw Error('Wait for the current upload');
  await saveQueue;active?.client.end();active=null;vault=null;passphrase=null;res.json({ok:true});
}));
app.get('/api/profiles',(req,res)=>{unlocked();res.json(vault.profiles.map(({password,privateKey,passphrase,...p})=>p));});
function profileFields(body, previous) {
  const { host, username } = body;
  const port = Number(body.port ?? 22);
  if (typeof host !== 'string' || !/^[A-Za-z0-9.:-]{1,253}$/.test(host) ||
      typeof username !== 'string' || !username.trim() || username.length > 128) {
    throw Error('Enter a valid host and username');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
  const moved = previous && (host !== previous.host || port !== previous.port);
  const prior = moved ? {} : previous ?? {};
  const fingerprint = String(body.fingerprint ?? prior.fingerprint ?? '');
  if (fingerprint && !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) throw Error('Invalid SSH fingerprint');
  const password = String(body.password ?? prior.password ?? '');
  const privateKey = String(body.privateKey ?? prior.privateKey ?? '');
  const passphrase = privateKey
    ? String(body.passphrase ?? (body.privateKey === undefined ? prior.passphrase : '') ?? '')
    : '';
  return {
    id: prior.id ?? randomUUID(), name: String(body.name || host).trim().slice(0, 100) || host,
    host, port, username, fingerprint, password, privateKey, passphrase,
  };
}
function profileMutation(handler) {
  return (req, res) => exclusive(async () => {
    unlocked();
    if (uploadBusy) throw Error('Wait for the current upload');
    const previous = req.params.id && vault.profiles.find(p => p.id === req.params.id);
    if (req.params.id && !previous) throw Error('Unknown profile');
    await handler(req, res, previous);
  });
}
app.post('/api/profiles', profileMutation(async (req, res) => {
  const profile = profileFields(req.body);
  await save(current => ({ ...current, profiles: [...current.profiles, profile] }));
  res.json({ id: profile.id });
}));
app.patch('/api/profiles/:id', profileMutation(async (req, res, previous) => {
  const profile = profileFields(req.body, previous);
  await save(current => ({
    ...current, profiles: current.profiles.map(p => p.id === previous.id ? profile : p),
  }));
  if (active?.profile.id === previous.id) {
    const settingsChanged = ['id', 'username', 'password', 'privateKey', 'passphrase', 'fingerprint']
      .some(key => profile[key] !== (previous[key] ?? ''));
    if (settingsChanged) {
      active.client.end();
      active = null;
    } else {
      active.profile = profile;
    }
  }
  res.json({ id: profile.id, connected: active?.profile.id ?? null });
}));
app.delete('/api/profiles/:id', profileMutation(async (req, res, previous) => {
  await save(current => ({
    ...current, profiles: current.profiles.filter(p => p.id !== previous.id),
  }));
  if (active?.profile.id === previous.id) {
    active.client.end();
    active = null;
  }
  res.json({ connected: active?.profile.id ?? null });
}));
app.post('/api/connect',async(req,res)=>exclusive(async()=>{
  if(uploadBusy)throw Error('Wait for the current upload');
  unlocked();const p=vault.profiles.find(p=>p.id===req.body.id);if(!p) throw Error('Unknown profile');
  // A pin can only be changed explicitly from the GUI, never by auto trust.
  if(req.body.fingerprint){if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(req.body.fingerprint)) throw Error('Invalid fingerprint');p.fingerprint=req.body.fingerprint;await save();}
  const client=await connect(p);active?.client.end();active={client,profile:p};client.on('close',()=>{if(active?.client===client) active=null;});res.json({ok:true});
}));
app.get('/api/browse',async(req,res)=>{
  const {client}=connected(req),s=await sftp(client);try{
    const dir = remoteFilePath(req.query.path ?? '/', { allowRoot: true });
    const list = await call(s,'readdir',dir);
    res.json(list.filter(f => f.filename !== '.' && f.filename !== '..').map(f=>({name:f.filename,directory:(f.attrs.mode&0o170000)===0o040000,symlink:(f.attrs.mode&0o170000)===0o120000,regular:(f.attrs.mode&0o170000)===0o100000,size:f.attrs.size,modified:f.attrs.mtime})).sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name)));
  }finally{s.end();}
});
app.get('/api/download',async(req,res)=>{
  const { client } = connected(req);
  const target = remoteFilePath(req.query.path);
  const channel = await sftp(client);
  try {
    const stat = await call(channel, 'stat', target);
    if ((stat.mode & 0o170000) !== 0o100000) throw Error('Select a regular file');
    res.attachment(path.posix.basename(target));
    res.set('Content-Length', String(stat.size));
    await pipeline(channel.createReadStream(target), res);
  } finally {
    channel.end();
  }
});
app.post('/api/files/action', (req, res) => exclusive(async () => {
  const { client } = connected(req, true);
  if (uploadBusy) throw Error('Wait for the current upload.');
  const { operation, confirm } = req.body;
  const target = remoteFilePath(req.body.path);
  const channel = await sftp(client);
  try {
    if (operation === 'mkdir') await call(channel, 'mkdir', target, { mode: 0o755 });
    else if (operation === 'rename') {
      const destination = remoteFilePath(req.body.destination);
      await requireMissing(channel, destination);
      await call(channel, 'rename', target, destination);
    } else if (operation === 'delete' && confirm === true) {
      const stat = await call(channel, 'lstat', target);
      await call(channel, (stat.mode & 0o170000) === 0o040000 ? 'rmdir' : 'unlink', target);
    } else throw Error('Unknown or unconfirmed file operation.');
    res.json({ ok: true });
  } finally {
    channel.end();
  }
}));
app.get('/api/containers',async(req,res)=>{
  const {client}=connected(req);const out=await exec(client,"docker ps -a --no-trunc --format '{{json .}}'");res.json(out.trim()?out.trim().split('\n').map(JSON.parse):[]);
});
app.get('/api/containers/:id/directories', async (req, res) => {
  const connection = connected(req);
  const directory = containerDirectoryPath(req.query.path ?? '/');
  const container = req.params.id;
  const command = containerDirectoryCommand(container, directory);
  const [output, mountOutput] = await Promise.all([
    exec(connection.client, command),
    exec(connection.client, `docker container inspect --format '{{json .Mounts}}' ${q(container)}`),
  ]);
  if (active !== connection) throw Error('The SSH connection changed. Reopen the directory browser.');
  const mounts = JSON.parse(mountOutput) ?? [];
  const folders = output.split('\0')
    .filter(entry => entry.startsWith('./'))
    .map(entry => entry.slice(2))
    .filter(name => name && name !== '.' && name !== '..' && !/[\/\u0000-\u001f\u007f\ufffd]/.test(name))
    .sort((a, b) => a.localeCompare(b));
  res.json({ path: directory, folders, selectionError: directorySelectionError(directory, mounts) });
});
function deploymentRecord(id, profileId) {
  const job = vault.jobs.find(entry => entry.id === id && entry.profile === profileId);
  if (!job) throw Error('Unknown deployment');
  return job;
}

function canDeleteDeploymentRecord(job, jobs) {
  const closed = status => status === 'failed' || status === 'rolled-back';
  if (closed(job.status)) return true;
  if (job.status !== 'deployed') return false;
  // Prune the oldest rollback point first so the visible chain has no gaps.
  const chain = jobs.filter(entry =>
    entry.profile === job.profile && entry.container === job.container &&
    entry.dest === job.dest && !closed(entry.status));
  return chain.at(-1)?.id === job.id &&
    chain.some(entry => entry.id !== job.id && entry.status === 'deployed');
}

app.get('/api/state', (req, res) => {
  const { profile } = connected(req);
  const history = vault.jobs.filter(job => job.profile === profile.id);
  const jobs = history.map(job => ({
    ...job, recordDeletable: canDeleteDeploymentRecord(job, history),
  }));
  res.json({ jobs, destinations: vault.destinations, busy });
});

app.get('/api/jobs/:id/backup', async (req, res) => {
  const connection = connected(req, true);
  const job = deploymentRecord(req.params.id, connection.profile.id);
  const archive = (job.recovery || paths(job.id, job.dest).root) + '/backup.tar';
  const channel = await sftp(connection.client);
  try {
    const stat = await call(channel, 'lstat', archive).catch(error => {
      if (error.code === 2) return null;
      throw error;
    });
    if (active !== connection) throw Error('The SSH connection changed. Try the download again.');
    if (!vault.jobs.includes(job)) throw Error('This deployment record was deleted.');
    if (!stat || (stat.mode & 0o170000) !== 0o100000 || !stat.size) {
      return res.status(404).json({ error: 'This deployment has no downloadable backup archive.' });
    }
    res.attachment('sshdockercp-backup-' + job.id + '.tar');
    res.set('Content-Length', String(stat.size));
    if (req.method === 'HEAD') return res.end();
    await pipeline(channel.createReadStream(archive), res);
  } finally {
    channel.end();
  }
});

app.delete('/api/jobs/:id', (req, res) => exclusive(async () => {
  const { profile } = connected(req, true);
  if (uploadBusy) throw Error('Wait for the current upload.');
  const job = deploymentRecord(req.params.id, profile.id);
  if (req.body?.confirm !== 'DELETE RECORD') throw Error('Confirm record deletion.');
  await save(current => {
    if (!canDeleteDeploymentRecord(job, current.jobs))
      throw Error('This record is still protected for deployment or rollback.');
    return { ...current, jobs: current.jobs.filter(entry => entry.id !== job.id) };
  });
  res.json({ ok: true });
}));

const uploadDir=path.join(data,'uploads');await fs.mkdir(uploadDir,{recursive:true,mode:0o700});
const storage={
  _handleFile(req,file,done){const target=path.join(uploadDir,randomUUID());let size=0;const meter=new Transform({transform(chunk,encoding,callback){size+=chunk.length;req.uploadBytes=(req.uploadBytes||0)+chunk.length;callback(req.uploadBytes>512*1024*1024?Error('Upload exceeds 512 MB total'):null,chunk);}});pipeline(file.stream,meter,createWriteStream(target,{mode:0o600})).then(()=>done(null,{path:target,size}),async e=>{await fs.rm(target,{force:true});done(e);});},
  _removeFile(req,file,done){fs.rm(file.path,{force:true}).then(()=>done(),done);}
};
const upload=multer({storage,limits:{files:2000,fileSize:100*1024*1024,fields:5,fieldSize:1024*1024}});
async function uploadFiles(req,res,next){try{connected(req,true);if(busy||uploadBusy)throw Error('Another upload or operation is running');uploadBusy=true;upload.array('files',2000)(req,res,async error=>{if(error){uploadBusy=false;await Promise.all((req.files||[]).map(f=>fs.rm(f.path,{force:true})));next(error);}else next();});}catch(e){next(e);}}
app.post('/api/files/upload', uploadFiles, async (req, res) => {
  try {
    await exclusive(async () => {
      const { client } = connected(req, true);
      const folder = remoteFilePath(req.body.path, { allowRoot: true });
      const names = JSON.parse(req.body.names || '[]');
      if (!Array.isArray(names) || !req.files?.length || names.length !== req.files.length)
        throw Error('Choose files to upload.');
      const targets = names.map(name => path.posix.join(folder, remoteFileName(name)));
      if (new Set(targets).size !== targets.length) throw Error('Duplicate upload names.');
      const channel = await sftp(client);
      let uploaded = 0;
      try {
        for (const target of targets) await requireMissing(channel, target);
        for (const [index, target] of targets.entries()) {
          await uploadRemoteFile(channel, req.files[index].path, target);
          uploaded++;
        }
        res.json({ uploaded });
      } catch (error) {
        if (!uploaded) throw error;
        res.json({ uploaded, error: error.message });
      } finally {
        channel.end();
      }
    });
  } finally {
    try {
      await Promise.all((req.files || []).map(file => fs.rm(file.path, { force: true })));
    } finally {
      uploadBusy = false;
    }
  }
});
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
    if(intersectsMount(dest, inspect.Mounts)) throw Error('Destination intersects a mount. Use a release-based deployment for mounted projects.');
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
const require = createRequire(import.meta.url);
const terminalLibrary = path.dirname(require.resolve('@xterm/xterm/package.json'));
const fitLibrary = path.dirname(require.resolve('@xterm/addon-fit/package.json'));
const terminalAssets = new Map([
  ['xterm.mjs', path.join(terminalLibrary, 'lib/xterm.mjs')],
  ['xterm.css', path.join(terminalLibrary, 'css/xterm.css')],
  ['addon-fit.mjs', path.join(fitLibrary, 'lib/addon-fit.mjs')],
]);
app.get('/terminal-assets/:name', (req, res) => {
  const asset = terminalAssets.get(req.params.name);
  if (!asset) return res.sendStatus(404);
  res.sendFile(asset);
});
app.get(['/', '/index.html'], async (req, res) => {
  const html = await fs.readFile(path.join(base, 'public/index.html'), 'utf8');
  res.type('html').send(html.replace('__TERMINAL_STYLE_NONCE__', res.locals.styleNonce));
});
app.use(express.static(path.join(base,'public')));
app.use((error,req,res,next)=>{console.error(error.message);if(!res.headersSent)res.status(400).json({error:error.message,fingerprint:error.fingerprint});});
const port=Number(process.env.PORT||3210);
const bindAddress = process.env.DOCKPORT_BIND_ADDRESS || '127.0.0.1';
const server=app.listen(port,bindAddress,()=>console.log(`sshdockercp: listening on ${bindAddress}:${port}\nEncrypted vault: ${vaultFile}`));
installTerminal(server, (request, url) => {
  const { host, origin } = request.headers;
  return loopbackHost(host) && origin === `http://${host}` && hasSession(request.headers) &&
    vault && active && url.searchParams.get('profile') === active.profile.id && active.client;
});
server.requestTimeout=30*60*1000;
