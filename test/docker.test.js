import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {deployScript,rollbackScript} from '../lib/deploy.js';
import {containerDirectoryCommand} from '../lib/container-directories.js';

test('real Docker: overlay, preserve permissions, retain files, reject stale rollback and restore', {skip:process.env.DOCKPORT_DOCKER_TEST!=='1'},async()=>{
  const run=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'dockport-real-'));
  let container;const id=randomUUID(),stage='/tmp/dockport-'+id;
  try{
    container=run('run','-d','--network','none','alpine:3.22','sleep','600');
    run('exec',container,'sh','-c',"mkdir -p /var/www/html; printf old > /var/www/html/index.php; printf keep > /var/www/html/keep.php; chown -R 82:82 /var/www/html; chmod 640 /var/www/html/index.php");
    await fs.mkdir(stage+'/payload',{recursive:true,mode:0o700});await fs.mkdir(temp+'/recovery');await fs.mkdir(temp+'/home');
    await fs.writeFile(stage+'/payload/index.php','updated');await fs.writeFile(stage+'/payload/new.php','added');
    const job={id,container,dest:'/var/www/html',recovery:temp+'/recovery',paths:['index.php','new.php']};
    await fs.writeFile(temp+'/deploy.sh',deployScript(job));await fs.writeFile(temp+'/rollback.sh',rollbackScript(job));
    const shell=file=>execFileSync('/bin/sh',[temp+'/'+file],{encoding:'utf8',env:{...process.env,HOME:temp+'/home'}});
    shell('deploy.sh');
    assert.equal(run('exec',container,'cat','/var/www/html/index.php'),'updated');
    assert.equal(run('exec',container,'cat','/var/www/html/keep.php'),'keep');
    assert.equal(run('exec',container,'stat','-c','%u:%g:%a','/var/www/html/index.php'),'82:82:640');
    run('exec',container,'sh','-c',"mkdir /var/www/html/.config '/var/www/html/sub folder'; ln -s /var /var/www/html/link");
    const browse = directory => execFileSync('/bin/sh', ['-c', containerDirectoryCommand(container, directory)], {encoding:'utf8'});
    assert.deepEqual(browse('/var/www/html').split('\0').filter(Boolean).sort(), ['./.config', './sub folder']);
    assert.equal(browse('/var/www/html/sub folder'), '');
    assert.throws(() => browse('/var/www/html/link'), /symbolic link/);
    assert.equal(run('exec',container,'stat','-c','%u:%g:%a','/var/www/html/new.php'),'82:82:644');
    assert.ok((await fs.stat(temp+'/recovery/backup.tar')).size>0);
    // An unrelated release must not be overwritten by a stale rollback.
    run('exec',container,'sh','-c',"echo another-release > /var/www/html/.dockport-release");
    assert.throws(()=>shell('rollback.sh'));assert.equal(run('exec',container,'cat','/var/www/html/index.php'),'updated');
    run('exec',container,'sh','-c',`echo ${id} > /var/www/html/.dockport-release`);
    shell('rollback.sh');assert.equal(run('exec',container,'cat','/var/www/html/index.php'),'old');
    assert.throws(()=>run('exec',container,'test','-e','/var/www/html/new.php'));
    assert.equal(run('exec',container,'stat','-c','%u:%g:%a','/var/www/html/index.php'),'82:82:640');
  }finally{if(container)run('rm','-f',container);await fs.rm(stage,{recursive:true,force:true});await fs.rm(temp,{recursive:true,force:true});}
});
