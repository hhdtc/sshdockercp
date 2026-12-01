import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {unseal} from '../lib/security.js';
test('local API protects origins, sessions and encrypted credentials across restart',async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'dockport-test-'));
  const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
  let server;
  async function start(){server=spawn(process.execPath,['server.js'],{env:{...process.env,PORT:String(port),DOCKPORT_DATA:temp},stdio:['ignore','pipe','pipe']});await new Promise((resolve,reject)=>{server.stdout.on('data',()=>resolve());server.on('error',reject);server.on('exit',c=>reject(Error('Server exited '+c)));});}
  async function stop(){if(server&&!server.killed){const p=new Promise(r=>server.once('exit',r));server.kill();await p;}}
  const url=`http://127.0.0.1:${port}/api/`;
  try{await start();let res=await fetch(url+'profiles');assert.equal(res.status,401);
    res=await fetch(url+'bootstrap');const cookie=res.headers.get('set-cookie').split(';')[0];assert.equal((await res.json()).exists,false);
    const headers={cookie,'content-type':'application/json','x-dockport':'1'};
    res=await fetch(url+'unlock',{method:'POST',headers:{...headers,origin:'https://evil.example'},body:'{}'});assert.equal(res.status,403);
    res=await fetch(url+'unlock',{method:'POST',headers:{cookie,'content-type':'application/json'},body:'{}'});assert.equal(res.status,403);
    res=await fetch(url+'unlock',{method:'POST',headers,body:JSON.stringify({passphrase:'unique test vault passphrase'})});assert.equal(res.status,200);
    res=await fetch(url+'profiles',{method:'POST',headers,body:JSON.stringify({name:'Test',host:'localhost',username:'deploy',password:'secret-credential'})});assert.equal(res.status,200);
    res=await fetch(url+'profiles',{headers});const list=await res.json();assert.equal(list.length,1);assert.equal(list[0].password,undefined);
    const raw=await fs.readFile(path.join(temp,'vault.json'),'utf8');assert.ok(!raw.includes('secret-credential'));assert.ok(!raw.includes('localhost'));
    await stop();await start();res=await fetch(url+'bootstrap');const cookie2=res.headers.get('set-cookie').split(';')[0];assert.equal((await res.json()).unlocked,false);
    res=await fetch(url+'unlock',{method:'POST',headers:{...headers,cookie:cookie2},body:JSON.stringify({passphrase:'unique test vault passphrase'})});assert.equal(res.status,200);
    res=await fetch(url+'profiles',{headers:{cookie:cookie2}});assert.equal((await res.json())[0].name,'Test');
    const editHeaders={...headers,cookie:cookie2};
    const edit=(id,body)=>fetch(url+'profiles/'+id,{method:'PATCH',headers:editHeaders,body:JSON.stringify(body)});
    const readVault=async()=>unseal(await fs.readFile(path.join(temp,'vault.json'),'utf8'),'unique test vault passphrase');
    const {id}=list[0];
    res=await edit(id,{name:'Renamed',host:'localhost',username:'deploy',port:22});
    assert.deepEqual(await res.json(),{id,connected:null});
    assert.equal((await readVault()).profiles[0].password,'secret-credential');
    res=await edit(id,{name:'Moved',host:'localhost',username:'deploy',port:2222});
    assert.equal(res.status,200);
    const moved=await res.json();
    assert.notEqual(moved.id,id);
    assert.equal((await readVault()).profiles[0].password,'');
    res=await edit(moved.id,{name:'Moved',host:'localhost',username:'deploy',port:2222,password:'temporary replacement'});
    assert.equal(res.status,200);
    res=await edit(moved.id,{name:'Moved',host:'localhost',username:'deploy',port:2222,password:''});
    assert.equal(res.status,200);
    assert.equal((await readVault()).profiles[0].password,'');
    res=await fetch(url+'profiles/'+moved.id,{method:'DELETE',headers:editHeaders});
    assert.equal(res.status,200);
    assert.deepEqual((await readVault()).profiles,[]);
  }finally{await stop();await fs.rm(temp,{recursive:true,force:true});}
});
