'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {chooseUpdate,checkUpdate,downloadUpdate,packageFor}=require('../lib/updates');
function release(version,overrides={}){
  return {tag_name:'ripdisc-terminal-v'+version+'-abcdef1',draft:false,prerelease:true,assets:[...new Set(['win32','linux'].flatMap(platform=>[false,true].flatMap(portable=>Object.values(packageFor(version,platform,portable)))))].map(name=>({name})),...overrides};
}
test('updater chooses only newer published terminal releases with complete matching packages',()=>{
  const releases=[release('1.1.1'),release('1.1.2'),release('1.2.0'),release('2.0.0',{draft:true}),release('9.0.0',{tag_name:'v9.0.0'}),release('1.3.0',{assets:[]})];
  assert.equal(chooseUpdate(releases,'1.1.1','win32',true).name,'Ripdisc-1.2.0-windows-portable.exe');
  assert.equal(chooseUpdate(releases,'1.1.1','linux',false).name,'Ripdisc-1.2.0-linux-x64.deb');
  assert.equal(chooseUpdate(releases,'1.1.1','linux',true).name,'Ripdisc-1.2.0-linux-x64.AppImage');
  assert.equal(chooseUpdate(releases,'1.2.0','win32',false),null);
});
test('release check uses GitHub CLI authentication and reports failure',async()=>{
  const update=await checkUpdate('1.1.1','win32',false,async(cmd,args)=>{
    assert.equal(cmd,'gh');assert.deepEqual(args,['api','repos/Disc-Drive/Ripdisc/releases?per_page=100']);
    return {code:0,stdout:JSON.stringify([release('1.1.2')])};
  });
  assert.equal(update.version,'1.1.2');
  await assert.rejects(checkUpdate('1.1.1','win32',false,async()=>({code:1,stderr:'secret not printed'})),/authentication or release check failed/);
});
test('update downloads exact assets and verifies digest before returning executable',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-update-'));
  const update=chooseUpdate([release('1.1.2')],'1.1.1','linux',true);
  const bytes='sample package';
  const hash=crypto.createHash('sha256').update(bytes).digest('hex');
  try {
    function fixture(checksum){return async(cmd,args)=>{
      assert.equal(cmd,'gh');assert.ok(args.includes(update.name));assert.ok(args.includes(update.checksum));
      const directory=args[args.indexOf('--dir')+1];
      await fs.writeFile(path.join(directory,update.name),bytes);
      await fs.writeFile(path.join(directory,update.checksum),checksum+'  '+update.name+'\n');
      return {code:0};
    };}
    const file=await downloadUpdate(update,root,fixture(hash));
    assert.equal(await fs.readFile(file,'utf8'),bytes);
    await assert.rejects(downloadUpdate(update,root,fixture('0'.repeat(64))),/checksum did not match/);
    assert.equal((await fs.readdir(path.join(root,'Ripdisc-updates'))).length,1);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});
