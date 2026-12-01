import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {deployScript,rollbackScript} from '../lib/deploy.js';
const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'/bin/bash';
const unix=p=>p.replaceAll('\\','/').replace(/^([A-Za-z]):/,(_,d)=>'/'+d.toLowerCase());
test('deployment scripts survive copy failure, switch failure and support exact rollback',async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'dockport-deploy-')),root=unix(temp);
  try{
    await fs.mkdir(path.join(temp,'bin'));await fs.mkdir(path.join(temp,'home'));
    // A filesystem-backed Docker stand-in exercises the real generated shell scripts.
    await fs.writeFile(path.join(temp,'bin','flock'),'#!/bin/sh\nexit 0\n',{mode:0o755});
    await fs.writeFile(path.join(temp,'bin','docker'),`#!/bin/bash
set -eu
if test "$1" = inspect; then
  if test "$2" = -f; then echo true; else echo '[]'; fi
elif test "$1" = cp; then
  if test "$3" = -; then
    test "\${FAILURE:-}" != backup || exit 71
    tar -C "$FIXTURE/container/var/www" -cf - html
  else
    test "\${FAILURE:-}" != copy || exit 72
    source="$2"; target="\${3#*:}"; target=$(printf '%s' "$target" | sed "s|/var/www|$FIXTURE/container/var/www|g")
    cp -R "$source" "$target"
  fi
elif test "$1" = exec; then
  shift; if test "$1" = -u; then shift 2; fi; shift
  if test "$1" = sh; then
    command="$3"; command=$(printf '%s' "$command" | sed "s|/var/www|$FIXTURE/container/var/www|g")
    if test "\${FAILURE:-}" = switch && [[ "$command" == *'if mv '* ]]; then
      command="\${command/if mv /if false \&\& mv }"
    fi
    bash -c "$command"
  else
    args=(); for arg in "$@"; do args+=("$(printf '%s' "$arg" | sed "s|/var/www|$FIXTURE/container/var/www|g")"); done
    "\${args[@]}"
  fi
else exit 99; fi
`,{mode:0o755});
    for(const failure of ['backup','copy','switch','']){
      const scenario=path.join(temp,failure||'success'),fixture=unix(scenario);
      await fs.mkdir(path.join(scenario,'container','var','www','html'),{recursive:true});
      await fs.writeFile(path.join(scenario,'container','var','www','html','index.php'),'old version');
      await fs.writeFile(path.join(scenario,'container','var','www','html','keep.php'),'keep me');
      const job={id:'12345678-1234-1234-1234-123456789abc',container:'a'.repeat(64),dest:'/var/www/html',paths:['index.php','new.php']};
      const stage=fixture+'/stage';await fs.mkdir(path.join(scenario,'stage','payload'),{recursive:true});
      await fs.writeFile(path.join(scenario,'stage','payload','index.php'),'new version');await fs.writeFile(path.join(scenario,'stage','payload','new.php'),'added');
      const rewrite=s=>s.replaceAll('/tmp/dockport-'+job.id,stage);
      await fs.writeFile(path.join(scenario,'deploy.sh'),rewrite(deployScript(job)));
      await fs.writeFile(path.join(scenario,'rollback.sh'),rewrite(rollbackScript(job)));
      const env={...process.env,FIXTURE:fixture,FAILURE:failure};
      const run=file=>spawnSync(bash,['-c',`export HOME='${root}/home'; export PATH='${root}/bin':"$PATH"; bash '${fixture}/${file}'`],{env,encoding:'utf8'});
      const result=run('deploy.sh');
      const current=path.join(scenario,'container','var','www','html','index.php');
      if(failure){assert.notEqual(result.status,0,`${failure}: ${result.stderr}`);assert.equal(await fs.readFile(current,'utf8'),'old version',failure);}
      else{assert.equal(result.status,0,result.stderr);assert.equal(await fs.readFile(current,'utf8'),'new version');assert.equal(await fs.readFile(path.join(path.dirname(current),'keep.php'),'utf8'),'keep me');assert.equal(await fs.readFile(path.join(scenario,'stage','phase'),'utf8'),'deployed\n');
        const rollback=run('rollback.sh');assert.equal(rollback.status,0,rollback.stderr);assert.equal(await fs.readFile(current,'utf8'),'old version');await assert.rejects(fs.access(path.join(path.dirname(current),'new.php')));
        assert.notEqual(run('rollback.sh').status,0,'repeated rollback must fail safely');assert.equal(await fs.readFile(current,'utf8'),'old version');
      }
    }
  }finally{await fs.rm(temp,{recursive:true,force:true});}
});
