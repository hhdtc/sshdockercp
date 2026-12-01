import { Client } from 'ssh2';
import { createHash } from 'node:crypto';
export function connect(profile) {
  return new Promise((resolve,reject) => {
    const client = new Client(); let observed;
    client.on('error', error => { if(observed && observed !== profile.fingerprint) { const e = Error('Verify the SSH host fingerprint using a trusted channel, then paste it into the connection form.'); e.fingerprint = observed; reject(e); } else reject(error); });
    client.on('ready',()=>resolve(client));
    client.connect({host:profile.host,port:Number(profile.port)||22,username:profile.username,password:profile.password||undefined,privateKey:profile.privateKey||undefined,passphrase:profile.passphrase||undefined,readyTimeout:15000,keepaliveInterval:10000,keepaliveCountMax:3,hostVerifier:key=>{observed='SHA256:'+createHash('sha256').update(key).digest('base64').replace(/=+$/,'');return observed===profile.fingerprint;}});
  });
}
export function exec(client, command) {
  return new Promise((resolve,reject)=>client.exec(command,(error,stream)=>{
    if(error) return reject(error); let out='',err='';
    stream.setEncoding('utf8');
    stream.on('data',d=>{out+=d; if(out.length>4*1024*1024) {stream.close();reject(Error('Command output exceeded limit'));}});
    stream.stderr.on('data',d=>{err=(err+d).slice(-16000);});
    stream.on('error',reject); stream.on('close',code=>code===0?resolve(out):reject(Error(err||out||`Remote command failed (${code})`)));
  }));
}
export const sftp = client => new Promise((resolve,reject)=>client.sftp((e,s)=>e?reject(e):resolve(s)));
export const call = (s,method,...args) => new Promise((resolve,reject)=>s[method](...args,(e,r)=>e?reject(e):resolve(r)));
