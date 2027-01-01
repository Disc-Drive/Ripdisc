'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { scanKeys, winScpKeys, discoverNas, testNas, validateFingerprint } = require('../lib/nas-setup');
const keyType = 'ssh-ed25519';
const len = Buffer.alloc(4); len.writeUInt32BE(keyType.length);
const blob = Buffer.concat([len,Buffer.from(keyType),Buffer.from([0,0,0,32]),Buffer.alloc(32,42)]);
const hash = crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/,'');
const fingerprint = 'ssh-ed25519 255 SHA256:'+hash;
const scan = 'nas.example '+keyType+' '+blob.toString('base64')+'\n';
const log = '. 2026-01-01 11:22:33.444 Host key fingerprint is:\n. 2026-01-01 11:22:33.445 '+fingerprint+'\n';
const nas = {host:'nas.example',port:22,username:'archive',hostKey:fingerprint,paths:[{path:'/Movies'},{path:'/Anime/Shows'}]};
test('Linux discovery hashes the actual public key without accepting it',async()=>{
  assert.deepEqual(scanKeys(scan),[{algorithm:keyType,fingerprint:'SHA256:'+hash}]);
  const keys=await discoverNas(nas,{}, {platform:'linux',find:k=>k,run:async(exe,args)=>{assert.equal(exe,'sshkeyscan');assert.deepEqual(args,['-T','8','-p','22','nas.example']);return {stdout:scan,code:0};}});
  assert.equal(keys[0].fingerprint,'SHA256:'+hash);
});
test('Windows discovery reads host-key record only and uses a clean strict session',async()=>{
  assert.equal(winScpKeys(log)[0].fingerprint,fingerprint);
  assert.deepEqual(winScpKeys(log.replace(/^\./gm,'!')),[]);
  assert.equal(winScpKeys(log.replace('SHA256:',''))[0].fingerprint,fingerprint);
  assert.equal(winScpKeys(log.replace(fingerprint,'Verifying host key ssh-ed25519 key with fingerprints '+fingerprint+', other'))[0].fingerprint,fingerprint);
  const keys=await discoverNas(nas,{}, {platform:'win32',find:k=>k,run:async(exe,args)=>{
    assert.equal(exe,'winscp');assert.ok(args.includes('/ini=nul'));
    const script=await fs.readFile(args.find(a=>a.startsWith('/script=')).slice(8),'utf8');
    assert.match(script,/option batch abort/);assert.match(script,/ripdisc-scan@nas.example/);assert.doesNotMatch(script,/-hostkey=|-privatekey=|archive@/);
    await fs.writeFile(args.find(a=>a.startsWith('/log=')).slice(5),log);
    return {code:1};
  }});
  assert.equal(keys[0].fingerprint,fingerprint);
});
test('Windows test pins discovered key and only checks remote folders',async()=>{
  const result=await testNas(nas,{}, {platform:'win32',find:k=>k,run:async(exe,args)=>{
    const script=await fs.readFile(args.find(a=>a.startsWith('/script=')).slice(8),'utf8');
    assert.ok(script.includes('-hostkey="ssh-ed25519 255 '+hash+'"'));
    assert.match(script,/cd "\/Movies"/);assert.match(script,/cd "\/Anime\/Shows"/);
    assert.doesNotMatch(script,/\b(?:put|mkdir)\b/);
    return {code:0};
  }});
  assert.equal(result.count,2);
});
test('Linux test rejects mismatched keys before authentication and verifies matching pin',async()=>{
  const run=async(exe,args,opts)=>{
    if(exe==='sshkeyscan')return {stdout:scan,code:0};
    assert.equal(exe,'sftp');assert.ok(args.includes('-oStrictHostKeyChecking=yes'));
    const keyFile=args.find(a=>a.startsWith('-oUserKnownHostsFile=')).split('=')[1];
    assert.equal(await fs.readFile(keyFile,'utf8'),scan);
    assert.match(opts.input,/cd "\/Movies"/);assert.match(opts.input,/cd "\/Anime\/Shows"/);
    assert.doesNotMatch(opts.input,/\b(?:put|mkdir)\b/);
    return {code:0};
  };
  const options={platform:'linux',find:k=>k,run};
  assert.equal((await testNas(nas,{},options)).count,2);
  await assert.rejects(testNas({...nas,hostKey:'SHA256:'+'B'.repeat(43)},{},options),/did not match/);
  await assert.rejects(testNas({...nas,hostKey:'*'},{},options),/valid SHA256/);
  assert.throws(()=>validateFingerprint('SHA256:'+hash+';*'),/valid SHA256/);
});
