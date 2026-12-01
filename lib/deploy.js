import { quote as q, destination, relative } from './security.js';
export function paths(id, dest) {
  destination(dest);
  if(!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid deployment ID');
  const parent=dest.slice(0,dest.lastIndexOf('/'));
  return {root:`/tmp/dockport-${id}`,next:`${parent}/.dockport-next-${id}`,old:`${parent}/.dockport-old-${id}`,failed:`${parent}/.dockport-replaced-${id}`};
}
export function deployScript(job) {
  const {id,container,dest}=job,p=paths(id,dest);
  const recovery=job.recovery||p.root;
  if(!/^[a-f0-9]{64}$/.test(container)) throw Error('Invalid container ID');
  // All user data is passed as quoted arguments. No arbitrary command endpoint exists.
  const swap=`set -eu
test -d ${q(dest)}
test ! -e ${q(p.old)}
test -d ${q(p.next)}
mv ${q(dest)} ${q(p.old)}
if mv ${q(p.next)} ${q(dest)}; then :; else mv ${q(p.old)} ${q(dest)}; exit 1; fi`;
  const permissions=(job.paths||[]).map(name=>{
    relative(name);const old=q(dest+'/'+name),next=q(p.next+'/'+name);
    return `if test -f ${old}; then chown "$(stat -c '%u:%g' ${old})" ${next}; chmod "$(stat -c '%a' ${old})" ${next}; else chown "$owner" ${next}; chmod 644 ${next}; fi`;
  });
  const dirs=[...new Set((job.paths||[]).flatMap(name=>name.split('/').slice(0,-1).map((_,i)=>name.split('/').slice(0,i+1).join('/'))))];
  const directoryPermissions=dirs.map(name=>{relative(name);const old=q(dest+'/'+name),next=q(p.next+'/'+name);return `if test -d ${old}; then chown "$(stat -c '%u:%g' ${old})" ${next}; chmod "$(stat -c '%a' ${old})" ${next}; else chown "$owner" ${next}; chmod 755 ${next}; fi`;});
  // Keep each exec argument below Linux's per-argument size limit for large uploads.
  const batches=[];let batch='',size=0;
  for(const command of [...directoryPermissions,...permissions]){if(size+command.length>24000&&batch){batches.push(batch);batch='';size=0;}batch+=command+'\n';size+=command.length+1;}
  if(batch)batches.push(batch);
  const permissionExec=batches.map(commands=>`docker exec -u 0 ${q(container)} sh -c ${q(`set -eu; owner=$(stat -c '%u:%g' ${q(dest)});\n${commands}`)}`).join('\n');
  return `#!/bin/sh
set -eu
umask 077
phase=failed
phase_file=${q(recovery+'/phase')}
trap 'rc=$?; if test "$rc" -ne 0; then printf "%s\\n" "$phase" > "$phase_file"; fi' EXIT
exec 9>"$HOME/.dockport-deploy.lock"
flock -n 9 || { echo 'Another sshdockercp operation is running' >&2; exit 1; }
cd ${q(p.root)}
docker inspect ${q(container)} > inspect.json
test "$(docker inspect -f '{{.State.Running}}' ${q(container)})" = true
docker exec ${q(container)} sh -c ${q(`set -eu; test -d ${q(dest)}; test "$(readlink -f ${q(dest)})" = ${q(dest)}; test -z "$(find ${q(dest)} -type l -print -quit)"; test -z "$(find ${q(dest)} ! -type f ! -type d -print -quit)"; test ! -e ${q(p.next)}; test ! -e ${q(p.old)}`)}
# Store the original Docker archive without extracting it on the host.
# This preserves metadata without requiring host root/chown privileges.
docker cp ${q(container+':'+dest)} - > ${q(recovery+'/backup.tar.partial')}
tar -tf ${q(recovery+'/backup.tar.partial')} >/dev/null
mv ${q(recovery+'/backup.tar.partial')} ${q(recovery+'/backup.tar')}
printf '%s\\n' backed-up > ${q(recovery+'/phase')}
docker exec -u 0 ${q(container)} cp -a ${q(dest)} ${q(p.next)}
docker cp ${q(p.root+'/payload/.')} ${q(container+':'+p.next+'/')}
docker exec -u 0 ${q(container)} sh -c ${q(`set -eu; chown "$(stat -c '%u:%g' ${q(dest)})" ${q(p.next)}; chmod "$(stat -c '%a' ${q(dest)})" ${q(p.next)}`)}
${permissionExec}
docker exec -u 0 ${q(container)} sh -c ${q(`printf '%s\\n' ${q(id)} > ${q(p.next+'/.dockport-release')}`)}
phase=needs-recovery
printf '%s\\n' switching > ${q(recovery+'/phase')}
docker exec -u 0 ${q(container)} sh -c ${q(swap)}
printf '%s\\n' deployed > ${q(recovery+'/phase')}
`;
}
export function rollbackScript(job) {
  const p=paths(job.id,job.dest),d=q(job.dest),c=q(job.container);
  return `#!/bin/sh
set -eu
umask 077
exec 9>"$HOME/.dockport-deploy.lock"
flock -n 9 || { echo 'Another sshdockercp operation is running' >&2; exit 1; }
docker exec -u 0 ${c} sh -c ${q(`set -eu
test -d ${q(p.old)}
test ! -e ${q(p.failed)}
if test -e ${d}; then test "$(cat ${q(job.dest+'/.dockport-release')})" = ${q(job.id)}; fi
if test -e ${d}; then mv ${d} ${q(p.failed)}; fi
if mv ${q(p.old)} ${d}; then :; else if test -e ${q(p.failed)}; then mv ${q(p.failed)} ${d}; fi; exit 1; fi`)}
printf '%s\\n' rolled-back > ${q((job.recovery||p.root)+'/phase')}
`;
}
