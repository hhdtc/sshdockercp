import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync,execFileSync} from 'node:child_process';

test('commit guard rejects sensitive files and synthetic secrets without revealing values',async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'sshdockercp-guard-'));
  const script=fileURLToPath(new URL('../scripts/check-secrets.mjs',import.meta.url));
  const git=(...args)=>execFileSync('git',args,{cwd:temp,encoding:'utf8'});
  const scan=(...args)=>spawnSync(process.execPath,[script,...args],{cwd:temp,encoding:'utf8'});
  try{
    git('init','-q');
    const synthetic=['gh','p_'].join('')+'A'.repeat(36);
    for(const [name,content] of [['vault.json','{}'],['sample.txt',synthetic],['key.txt','-----BEGIN PRIVATE KEY-----\n'+'A'.repeat(64)+'\n-----END PRIVATE KEY-----']]){
      await fs.writeFile(path.join(temp,name),content);git('add',name);
      const result=scan('--staged');assert.equal(result.status,1,name);assert.ok(!result.stderr.includes(content),'must redact secret values');
      git('rm','--cached',name);await fs.rm(path.join(temp,name));
    }
    await fs.writeFile(path.join(temp,'example.txt'),'Use your own credentials; no secret is stored here.');git('add','example.txt');assert.equal(scan('--staged').status,0);
    await fs.writeFile(path.join(temp,'sample.txt'),synthetic);git('add','sample.txt');
    git('-c','user.name=Test','-c','user.email=test@example.com','commit','--no-verify','-qm','Disposable synthetic fixture');
    git('rm','sample.txt');assert.equal(scan('--staged').status,0);assert.equal(scan('--history').status,1,'history must detect removed secrets');
  }finally{await fs.rm(temp,{recursive:true,force:true});}
});
