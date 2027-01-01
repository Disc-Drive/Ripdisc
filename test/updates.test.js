'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {chooseUpdate,checkUpdate,downloadUpdate,packageFor,getAsset}=require('../lib/updates');
function release(version,overrides={}){
  return {tag_name:'ripdisc-terminal-v'+version+'-abcdef1',draft:false,prerelease:true,assets:[...new Set(['win32','linux'].flatMap(platform=>[false,true].flatMap(portable=>Object.values(packageFor(version,platform,portable)))))].map(name=>({name,state:'uploaded'})),...overrides};
}
test('updater chooses only newer published terminal releases with complete matching packages',()=>{
  const releases=[release('1.1.1'),release('1.1.2'),release('1.2.0'),release('2.0.0',{draft:true}),release('9.0.0',{tag_name:'v9.0.0'}),release('1.3.0',{assets:[]})];
  assert.equal(chooseUpdate(releases,'1.1.1','win32',true).name,'Ripdisc-1.2.0-windows-portable.exe');
  assert.equal(chooseUpdate(releases,'1.1.1','linux',false).name,'Ripdisc-1.2.0-linux-x64.deb');
  assert.equal(chooseUpdate(releases,'1.1.1','linux',true).name,'Ripdisc-1.2.0-linux-x64.AppImage');
  assert.equal(chooseUpdate(releases,'1.2.0','win32',false),null);
});
test('public release lookup does not require or send any credentials',async()=>{
  const controller=new AbortController();
  const fetcher=async(url,opts)=>{
    assert.equal(url,'https://api.github.com/repos/Disc-Drive/Ripdisc/releases?per_page=100');
    assert.equal(opts.headers.Authorization,undefined);
    assert.ok(opts.signal);
    return Response.json([release('1.1.5')]);
  };
  assert.equal((await checkUpdate('1.1.4','win32',false,{fetcher,signal:controller.signal})).version,'1.1.5');
  assert.equal(await checkUpdate('1.1.5','win32',false,{fetcher}),null);
});
test('public release check reports HTTP errors without a sign-in requirement',async()=>{
  await assert.rejects(checkUpdate('1.1.4','win32',false,{fetcher:async()=>new Response(null,{status:404})}),/public Ripdisc release or package was not found/);
  await assert.rejects(checkUpdate('1.1.4','win32',false,{fetcher:async()=>new Response(null,{status:403,headers:{'x-ratelimit-remaining':'0'}})}),/rate limit/);
});
test('public asset downloads use canonical release URLs, verify checksum and reject unexpected hosts',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-update-'));
  const update=chooseUpdate([release('1.1.5')],'1.1.4','linux',true);
  const bytes='sample package';
  const hash=crypto.createHash('sha256').update(bytes).digest('hex');
  const prefix='https://github.com/Disc-Drive/Ripdisc/releases/download/'+update.tag+'/';
  update.size=Buffer.byteLength(bytes);
  try {
    function fixture(checksum){return async(url,opts)=>{
      assert.equal(opts.headers.Authorization,undefined);
      assert.equal(opts.headers.Accept,'application/octet-stream');
      if(url==='https://release-assets.githubusercontent.com/test')return new Response(bytes,{headers:{'content-type':'application/octet-stream'}});
      if(url===prefix+update.checksum)return new Response(checksum+'  '+update.name+'\n');
      assert.equal(url,prefix+update.name);
      return new Response(null,{status:302,headers:{location:'https://release-assets.githubusercontent.com/test'}});
    };}
    const file=await downloadUpdate(update,root,{fetcher:fixture(hash)});
    assert.equal(await fs.readFile(file,'utf8'),bytes);
    if(process.platform!=='win32')assert.ok((await fs.stat(file)).mode&0o111);
    await assert.rejects(downloadUpdate(update,root,{fetcher:fixture('0'.repeat(64))}),/checksum did not match/);
    assert.equal((await fs.readdir(path.join(root,'Ripdisc-updates'))).length,1);
    await assert.rejects(downloadUpdate(update,root,{fetcher:async()=>new Response(null,{status:302,headers:{location:'https://untrusted.example/test'}})}),/Unexpected GitHub asset host/);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('asset downloads reject HTML, JSON, and malformed package tags',async()=>{
  const tag='ripdisc-terminal-v1.1.5-abcdef1';
  for(const type of ['text/html','application/json'])await assert.rejects(getAsset(tag,'SHA256SUMS-windows.txt',async()=>new Response('invalid',{headers:{'content-type':type}})),/did not return a downloadable asset/);
  await assert.rejects(getAsset('../invalid','SHA256SUMS-windows.txt',async()=>{throw new Error('Unexpected fetch');}),/Invalid release asset/);
});
