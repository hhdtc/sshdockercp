import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import ssh2 from 'ssh2';
const {Server,utils}=ssh2;
import {connect,exec} from '../lib/ssh.js';
test('SSH rejects unpinned hosts before sending credentials and authenticates pinned hosts',async()=>{
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs1',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const pin='SHA256:'+createHash('sha256').update(utils.parseKey(privateKey).getPublicSSH()).digest('base64').replace(/=+$/,'');
  let attempts=0;const clients=[];
  const server=new Server({hostKeys:[privateKey]},client=>{clients.push(client);client.on('error',()=>{});client.on('authentication',ctx=>{attempts++;if(ctx.method==='password'&&ctx.password==='correct')ctx.accept();else ctx.reject();});client.on('ready',()=>client.on('session',accept=>accept().on('exec',(accept,reject,info)=>{const stream=accept();stream.write('connected');stream.exit(0);stream.end();})));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const profile={host:'127.0.0.1',port:server.address().port,username:'deploy',password:'correct',fingerprint:''};
  try{await assert.rejects(connect(profile),e=>e.fingerprint===pin);assert.equal(attempts,0);const client=await connect({...profile,fingerprint:pin});assert.equal(await exec(client,'check'),'connected');client.end();}
  finally{for(const c of clients)c.end();await new Promise(r=>server.close(r));}
});
