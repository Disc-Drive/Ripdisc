'use strict';
const test=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {dependencyStatus,installDependencies,downloadChecked}=require('../lib/dependencies');
test('Windows dependency installer only downloads missing CLI tools and re-detects installs',async()=>{
  const installed=new Map([['makemkv','C:\\Program Files\\MakeMKV\\makemkvcon.exe'],['winget','winget.exe']]);
  const find=key=>{if(!installed.has(key))throw Error('missing');return installed.get(key);};
  const calls=[];
  const result=await installDependencies({nas:{enabled:true}},{platform:'win32',find,run:async(cmd,args)=>{
    calls.push([cmd,args]);
    const id=args[args.indexOf('--id')+1];if(id==='HandBrake.HandBrake.CLI')installed.set('handbrake','HandBrakeCLI.exe');if(id==='WinSCP.WinSCP')installed.set('winscp','WinSCP.com');
    return {code:0};
  }});
  assert.equal(calls.length,2);assert.ok(calls.every(([cmd,args])=>cmd==='winget.exe'&&args.includes('--exact')&&args.includes('--source')));
  assert.ok(!calls.some(([,args])=>args.includes('GuinpinSoft.MakeMKV')));
  assert.deepEqual(result.errors,[]);assert.ok(result.status.every(s=>s.installed));
});
test('Ubuntu setup uses APT only for missing packages, and no MakeMKV compilation if installed',async()=>{
  const installed=new Set(['makemkv','sftp','eject']);
  const calls=[];
  const result=await installDependencies({nas:{enabled:true}},{platform:'linux',find:key=>{if(!installed.has(key))throw Error('missing');return '/usr/bin/'+key;},run:async(cmd,args)=>{
    calls.push([cmd,args]);if(args.includes('handbrake-cli'))installed.add('handbrake');return {code:0};}});
  assert.deepEqual(calls,[['pkexec',['/usr/bin/apt-get','update']],['pkexec',['/usr/bin/apt-get','install','-y','handbrake-cli']]]);
  assert.deepEqual(result.errors,[]);
});
test('official archive download requires matching SHA256 and discards a bad download',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-dependency-'));
  try {
    const body='vendor package',hash=crypto.createHash('sha256').update(body).digest('hex');
    const asset={file:'fixture.exe',sha256:hash};
    const fetcher=async()=>new Response(body);
    assert.equal(await fs.readFile(await downloadChecked(asset,dir,{fetcher}),'utf8'),body);
    await assert.rejects(downloadChecked({...asset,file:'bad.exe',sha256:'0'.repeat(64)},dir,{fetcher}),/SHA-256 verification failed/);
    assert.deepEqual(await fs.readdir(dir),['fixture.exe']);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
