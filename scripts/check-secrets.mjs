import {execFileSync} from 'node:child_process';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024});
const sensitive=/(?:^|\/)(?:\.env(?:\.(?!example$)[^/]*)?|\.ssh|\.aws|\.dockport|vault\.json(?:\.[^/]*)?|credentials(?:\.[^/]*)?\.json|id_(?:rsa|ed25519)[^/]*)(?:\/|$)|\.(?:pem|key|ppk|p12|pfx)$/i;
const rules=[
  ['private key material',/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----\s*\r?\n[A-Za-z0-9+/=]{20,}/],
  ['GitHub token',/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['AWS access key',/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['OpenAI-style key',/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/],
  ['Slack token',/\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
  ['credential in URL',/\b(?:https?|ssh|sftp):\/\/[^\s/:@]+:[^\s/@]{8,}@/],
];
const findings=new Set();let scanned=0;
function scan(name,content,where){
  scanned++;
  if(sensitive.test(name))findings.add(`${where}: ${name}: sensitive file must not be tracked`);
  for(const [label,pattern] of rules)if(pattern.test(content))findings.add(`${where}: ${name}: possible ${label}`);
  // Tests deliberately use short, readable dummy credentials; provider/key rules still apply there.
  if(!name.startsWith('test/'))for(const match of content.matchAll(/\b(?:password|passphrase|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*['"]([^'"\r\n]{12,})['"]/gi)){
    const value=match[1];if(/\s|example|placeholder|optional|process\.|\$\{/i.test(value))continue;
    const entropy=[...new Set(value)].reduce((sum,c)=>{const p=value.split(c).length-1;const f=p/value.length;return sum-f*Math.log2(f);},0);
    if(entropy>3.5)findings.add(`${where}: ${name}: possible hardcoded credential`);
  }
}
for(const name of git('ls-files','-z').split('\0').filter(Boolean)){
  let text;try{text=git('show',':'+name);}catch{continue;}
  scan(name,text,'index');
}
if(process.argv.includes('--history')){
  for(const entry of git('rev-list','--objects','--all').trim().split('\n')){
    const space=entry.indexOf(' ');if(space<0)continue;const sha=entry.slice(0,space),name=entry.slice(space+1);
    if(git('cat-file','-t',sha).trim()!=='blob')continue;
    scan(name,git('cat-file','-p',sha),'history '+sha.slice(0,12));
  }
}
if(findings.size){console.error('Credential check failed (values are redacted):\n'+[...findings].join('\n'));process.exitCode=1;}
else console.log(`Credential check passed: ${scanned} indexed/history file versions; no credential patterns or sensitive tracked files found.`);
