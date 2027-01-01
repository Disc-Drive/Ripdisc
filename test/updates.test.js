'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {chooseUpdate,checkUpdate,checkWithCredentials,downloadUpdate,packageFor,AuthRequired}=require('../lib/updates');
const {credentialStore,credentials,githubLogin}=require('../lib/update-auth');
const token='github_pat_example_long_enough';
function release(version,overrides={}){
  return {tag_name:'ripdisc-terminal-v'+version+'-abcdef1',draft:false,prerelease:true,assets:[...new Set(['win32','linux'].flatMap(platform=>[false,true].flatMap(portable=>Object.values(packageFor(version,platform,portable)))))].map((name,i)=>({name,id:i+1})),...overrides};
}
test('updater chooses only newer published terminal releases with complete matching packages',()=>{
  const releases=[release('1.1.1'),release('1.1.2'),release('1.2.0'),release('2.0.0',{draft:true}),release('9.0.0',{tag_name:'v9.0.0'}),release('1.3.0',{assets:[]})];
  assert.equal(chooseUpdate(releases,'1.1.1','win32',true).name,'Ripdisc-1.2.0-windows-portable.exe');
  assert.equal(chooseUpdate(releases,'1.1.1','linux',false).name,'Ripdisc-1.2.0-linux-x64.deb');
  assert.equal(chooseUpdate(releases,'1.1.1','linux',true).name,'Ripdisc-1.2.0-linux-x64.AppImage');
  assert.equal(chooseUpdate(releases,'1.2.0','win32',false),null);
});
test('private API 404 produces explicit authorization state and credentials are retried',async()=>{
  const fetcher=async(url,opts)=>{
    assert.equal(url,'https://api.github.com/repos/Disc-Drive/Ripdisc/releases?per_page=100');
    return opts.headers.Authorization==='Bearer '+token?Response.json([release('1.1.2')]):new Response(null,{status:404});
  };
  await assert.rejects(checkUpdate('1.1.1','win32',false,'',fetcher),AuthRequired);
  const result=await checkWithCredentials('1.1.1','win32',false,[{token:'bad',source:'old'},{token,source:'GitHub CLI'}],fetcher);
  assert.equal(result.update.version,'1.1.2');
  assert.equal(result.credential.source,'GitHub CLI');
});
test('authenticated asset download strips auth from CDN redirect and verifies digest',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-update-'));
  const update=chooseUpdate([release('1.1.2')],'1.1.1','linux',true);
  const bytes='sample package';
  const hash=crypto.createHash('sha256').update(bytes).digest('hex');
  update.size=Buffer.byteLength(bytes);
  try {
    function fixture(checksum){return async(url,opts)=>{
      if(url==='https://release-assets.githubusercontent.com/test'){
        assert.equal(opts.headers.Authorization,undefined);
        return new Response(bytes,{headers:{'content-type':'application/octet-stream'}});
      }
      assert.equal(opts.headers.Authorization,'Bearer '+token);
      assert.equal(opts.headers.Accept,'application/octet-stream');
      if(url.endsWith('/'+update.checksumId))return new Response(checksum+'  '+update.name+'\n');
      assert.ok(url.endsWith('/'+update.assetId));
      return new Response(null,{status:302,headers:{location:'https://release-assets.githubusercontent.com/test'}});
    };}
    const file=await downloadUpdate(update,root,token,{fetcher:fixture(hash)});
    assert.equal(await fs.readFile(file,'utf8'),bytes);
    await assert.rejects(downloadUpdate(update,root,token,{fetcher:fixture('0'.repeat(64))}),/checksum did not match/);
    assert.equal((await fs.readdir(path.join(root,'Ripdisc-updates'))).length,1);
    await assert.rejects(downloadUpdate(update,root,token,{fetcher:async()=>new Response(null,{status:302,headers:{location:'https://untrusted.example/test'}})}),/Unexpected GitHub asset host/);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('credential persistence uses OS encryption and never Linux basic_text',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-auth-'));
  const fakeStorage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'kwallet',encryptString:t=>Buffer.from(t).map(b=>b^42),decryptString:b=>Buffer.from(b).map(x=>x^42).toString()};
  try{
    const store=credentialStore(root,fakeStorage,'linux');
    assert.equal(store.save(token,true),true);
    assert.ok(!(await fs.readFile(path.join(root,'update-credential.bin'))).includes(token));
    assert.equal(credentialStore(root,fakeStorage,'linux').read(),token);
    store.clear();
    const insecure=credentialStore(root,{...fakeStorage,getSelectedStorageBackend:()=>'basic_text'},'linux');
    assert.equal(insecure.save(token,true),false);
    assert.equal(insecure.read(),token);
    assert.deepEqual(await fs.readdir(root),[]);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('reuses authenticated CLI and excludes environment credentials from device login',async()=>{
  const list=await credentials({read:()=>token},{env:{GH_TOKEN:token},find:()=>'/fake/gh',run:async()=>({code:0,stdout:token})});
  assert.deepEqual(list,[{token,source:'Ripdisc'}]);
  let code;
  await githubLogin({env:{GH_TOKEN:token,GITHUB_TOKEN:token},find:()=>'/fake/gh',onCode:c=>code=c,run:async(exe,args,opts)=>{
    assert.equal(exe,'/fake/gh');
    assert.ok(args.includes('--web'));
    assert.equal(opts.env.GH_TOKEN,undefined);
    assert.equal(opts.env.GITHUB_TOKEN,undefined);
    opts.onLine('First copy your one-time code: ABCD-EFGH');
    return {code:0};
  }});
  assert.equal(code,'ABCD-EFGH');
});
