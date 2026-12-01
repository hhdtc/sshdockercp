import test from 'node:test';
import assert from 'node:assert/strict';
import { seal,unseal,relative,destination,quote } from '../lib/security.js';
import { deployScript,rollbackScript,paths } from '../lib/deploy.js';
test('vault encryption authenticates ciphertext and rejects the wrong passphrase',()=>{
  const secret={password:'never-plaintext',privateKey:'private-key'};
  const encrypted=seal(secret,'a long unique passphrase');
  assert.ok(!encrypted.includes(secret.password));assert.deepEqual(unseal(encrypted,'a long unique passphrase'),secret);
  assert.throws(()=>unseal(encrypted,'wrong passphrase'));
  const tampered=JSON.parse(encrypted);tampered.tag=Buffer.alloc(16).toString('base64');assert.throws(()=>unseal(JSON.stringify(tampered),'a long unique passphrase'));
  assert.notEqual(seal(secret,'a long unique passphrase'),encrypted);
});
test('upload paths cannot escape staging or inject shell commands',()=>{
  for(const p of ['/etc/passwd','../file','foo/../../file','foo\\bar','a//b','a/./b','$(id)','x\nname','x;rm'])assert.throws(()=>relative(p),p);
  for(const p of ['index.php','app/hello world.php','项目/config.php'])assert.equal(relative(p),p);
  assert.equal(quote("a'b"),"'a'\\''b'");
});
test('destinations reject roots, traversal, system paths and shell injection',()=>{
  for(const p of ['/','/var','/etc/config','/var/../html','/var/./html','/var/www;id','relative/path','/var/www/'])assert.throws(()=>destination(p),p);
  assert.equal(destination('/var/www/html'),'/var/www/html');
});
test('deployment validates identity and backup precedes container mutation',()=>{
  const job={id:'12345678-1234-1234-1234-123456789abc',container:'a'.repeat(64),dest:'/var/www/html'};
  const script=deployScript(job);assert.ok(script.indexOf('/backup.tar.partial')<script.indexOf('docker exec -u 0'));
  assert.match(script,/flock -n/);assert.match(script,/nohup|phase=needs-recovery/);assert.match(rollbackScript(job),/\.dockport-release/);
  assert.throws(()=>paths('invalid',job.dest));assert.throws(()=>deployScript({...job,container:'$(id)'}));
});
