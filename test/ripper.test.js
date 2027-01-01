'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {runRip,verifiedLocalCopy,matchingHostKeys,progressFromLine}=require('../lib/ripper');
const {runProcess}=require('../lib/platform');

async function fixture(fn) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-ripper-'));
  try { await fn(root); } finally { await fs.rm(root,{recursive:true,force:true}); }
}
function job(root,platform) {
  return {discName:'Sample Movie',driveLetter:platform==='win32'?'D':'/dev/sr0',destinationType:'local',
    destination:path.join(root,'destination'),isTV:false,season:1,minLengthSeconds:3600,
    nas:{host:'nas',username:'archive',port:22,privateKey:'',hostKey:''},tools:{},workRoot:path.join(root,'work'),encoder:'auto'};
}
function mocks(platform,calls,{failEncode=false}={}) {
  return {platform,find:key=>key,eject:async id=>{calls.push(['eject',id]);},
    run:async(cmd,args,opts)=>{
      calls.push([cmd,...args]);
      if(cmd==='makemkv') {await fs.writeFile(path.join(args.at(-1),'title01.mkv'),'test source');opts.onLine('PRGV:0,50,100');}
      if(cmd==='nvidia-smi')return {code:0,stdout:'GPU 0'};
      if(cmd==='handbrake') {
        if(failEncode||args.includes('nvenc_h265'))return {code:1,stdout:'',stderr:'NVENC failed'};
        await fs.writeFile(args[args.indexOf('-o')+1],'test encoded file');
        opts.onLine('Encoding: task 1 of 1, 75.00 %');
      }
      return {code:0,stdout:'',stderr:''};
    }};
}
for(const platform of ['linux','win32'])test(platform+' full mocked rip: native drive syntax, encoder fallback, verified output, eject and cleanup',()=>fixture(async root=>{
  const calls=[],states=[];
  const result=await runRip(job(root,platform),{status:s=>states.push(s)},mocks(platform,calls));
  assert.equal(result.ok,true);
  assert.equal(result.outputFolder,path.join(root,'destination','Sample Movie'));
  assert.equal(await fs.readFile(path.join(root,'destination','Sample Movie','Sample Movie.mp4'),'utf8'),'test encoded file');
  assert.ok(calls.some(c=>c.includes(platform==='win32'?'dev:D:':'dev:/dev/sr0')));
  assert.ok(calls.some(c=>c.includes('nvenc_h265')));
  assert.ok(calls.some(c=>c.includes('x265')));
  assert.equal(states.at(-1).state,'complete');
  assert.equal((await fs.readdir(path.join(root,'work','Jobs'))).length,0);
  assert.ok(calls.some(c=>c[0]==='eject'));
}));
test('failed encoding leaves the source and does not eject',()=>fixture(async root=>{
  const calls=[];
  const result=await runRip(job(root,'linux'),{},mocks('linux',calls,{failEncode:true}));
  assert.equal(result.ok,false);
  assert.ok(result.jobRoot);
  assert.equal(path.basename(path.dirname(result.jobRoot)),'Sample Movie');
  assert.deepEqual(await fs.readdir(path.join(result.jobRoot,'MKV')),['title01.mkv']);
  assert.ok(!calls.some(c=>c[0]==='eject'));
}));
test('Linux NAS submits an SFTP batch without a shell',()=>fixture(async root=>{
  const calls=[];
  const j=job(root,'linux');
  j.destinationType='nas';j.destination='/media/movies';j.encoder='x265';
  const m=mocks('linux',calls);const previous=m.run;
  let batch;
  m.run=async(cmd,args,options)=>{if(cmd==='sftp'){batch=options.input;calls.push([cmd,...args]);return {code:0,stdout:'',stderr:''};}return previous(cmd,args,options);};
  const result=await runRip(j,{},m);
  assert.equal(result.ok,true);assert.ok(batch.includes('cd "/media/movies/"'));assert.ok(batch.includes('-mkdir "./Sample Movie"\ncd "./Sample Movie"'));assert.match(batch,/put \*\.mp4/);assert.ok(calls.some(c=>c.includes('-oStrictHostKeyChecking=yes')));
}));
test('Windows NAS retains WinSCP input and selected destination',()=>fixture(async root=>{
  const calls=[];const j=job(root,'win32');j.destinationType='nas';j.destination='/media/tv';j.encoder='x265';j.nas.hostKey='ssh-ed25519 test-fingerprint';
  const m=mocks('win32',calls);const previous=m.run;let script;
  m.run=async(cmd,args,options)=>{if(cmd==='winscp'){script=await fs.readFile(args.find(a=>a.startsWith('/script=')).slice(8),'utf8');return {code:0,stdout:'',stderr:''};}return previous(cmd,args,options);};
  assert.equal((await runRip(j,{},m)).ok,true);
  assert.ok(script.includes('sftp://archive@nas:22/'));assert.ok(script.includes('"/media/tv/"'));assert.ok(script.includes('mkdir "./Sample Movie"\r\noption batch abort\r\ncd "./Sample Movie"'));
}));
test('host fingerprint matching rejects mismatches',()=>{
  const key=Buffer.from('example public key');const hash=crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/,'');
  const line='nas ssh-ed25519 '+key.toString('base64');
  assert.deepEqual(matchingHostKeys(line,'SHA256:'+hash),[line]);assert.deepEqual(matchingHostKeys(line,'SHA256:AAAA'),[]);
});
test('verified local copy refuses an existing different file',()=>fixture(async root=>{
  const dir=path.join(root,'dest');await fs.mkdir(dir);const source=path.join(root,'movie.mp4');await fs.writeFile(source,'original');
  await verifiedLocalCopy(source,dir,()=>{});await verifiedLocalCopy(source,dir,()=>{});
  await fs.writeFile(path.join(dir,'movie.mp4'),'other');
  await assert.rejects(verifiedLocalCopy(source,dir,()=>{}),/different file/);
}));
test('process runner keeps argument boundaries and captures progress streams',async()=>{
  const lines=[];
  const result=await runProcess(process.execPath,['-e','console.log(process.argv[1]);console.error("progress");','file with spaces'],{onLine:(line,stream)=>lines.push([stream,line])});
  assert.equal(result.code,0);assert.ok(lines.some(l=>l[1]==='file with spaces'));assert.ok(lines.some(l=>l[1]==='progress'));
  assert.equal(progressFromLine('rip','PRGV:0,30,100'),30);assert.equal(progressFromLine('encode','Encoding: 44.50 %'),44.5);
});
for(const platform of ['linux','win32'])test(platform+' anime NAS verifies exact folder before accessing disc',()=>fixture(async root=>{
  const calls=[],scripts=[];const j=job(root,platform);j.mode='anime-movie';j.destinationType='nas';j.destination='/archive/Plex Folders/Anime/Movies';j.encoder='x265';
  const m=mocks(platform,calls);const previous=m.run;
  m.run=async(cmd,args,options)=>{
    if(cmd==='sftp'||cmd==='winscp'){
      const script=cmd==='sftp'?options.input:await fs.readFile(args.find(a=>a.startsWith('/script=')).slice(8),'utf8');
      scripts.push(script);calls.push([cmd,...args]);return {code:1,stdout:'',stderr:'missing folder'};
    }
    return previous(cmd,args,options);
  };
  const result=await runRip(j,{},m);
  assert.equal(result.ok,false);assert.match(result.error,/Unable to open NAS destination/);
  assert.ok(scripts[0].includes('cd "/archive/Plex Folders/Anime/Movies/"'));assert.ok(!calls.some(c=>c[0]==='makemkv'));
}));

for(const platform of ['linux','win32'])for(const discFolders of [true,false])test(platform+' NAS creates and verifies named series directories; discFolders='+discFolders,()=>fixture(async root=>{
  const calls=[],scripts=[];
  const j={...job(root,platform),discName:'Example Show',mode:'tv',isTV:true,season:2,discNumber:3,startingEpisode:5,destinationType:'nas',destination:'/library/TV Shows',encoder:'x265',nas:{host:'nas',username:'archive',port:22,discFolders}};
  const m=mocks(platform,calls);const previous=m.run;
  m.run=async(cmd,args,options)=>{
    if(cmd==='sftp'||cmd==='winscp'){
      scripts.push(cmd==='sftp'?options.input:await fs.readFile(args.find(a=>a.startsWith('/script=')).slice(8),'utf8'));
      return {code:0,stdout:'',stderr:''};
    }
    return previous(cmd,args,options);
  };
  const result=await runRip(j,{},m);
  assert.equal(result.ok,true);
  assert.equal(result.outputFolder,'/library/TV Shows/Example Show/Season 02'+(discFolders?'/Disc 03 - E05':''));
  assert.equal(scripts.length,2);
  assert.ok(scripts[0].includes('cd "/library/TV Shows/"'));assert.ok(!scripts[0].includes('put '));
  for(const component of ['Example Show','Season 02',...(discFolders?['Disc 03 - E05']:[])]){
    assert.ok(scripts[1].includes('mkdir "./'+component+'"'));
    assert.ok(scripts[1].includes('cd "./'+component+'"'));
  }
  if(!discFolders)assert.ok(!scripts[1].includes('mkdir "./Disc'));
}));
test('canceling a rip stops the media pipeline and retains named working files without advancing state or ejecting',()=>fixture(async root=>{
  const controller=new AbortController(),calls=[];
  const j={...job(root,'linux'),discName:'Example Show',isTV:true,mode:'tv',season:1,discNumber:2,startingEpisode:5,encoder:'x265'};
  const adapter={platform:'linux',signal:controller.signal,find:key=>key,eject:async()=>{calls.push('eject');},run:async(cmd,args,options)=>{
    calls.push(cmd);
    assert.equal(options.signal,controller.signal);
    if(cmd==='makemkv'){
      await fs.writeFile(path.join(args.at(-1),'title01.mkv'),'partially ripped title');
      controller.abort();
    }
    return {code:0,stdout:''};
  }};
  const result=await runRip(j,{},adapter);
  assert.equal(result.ok,false);
  assert.equal(result.canceled,true);
  assert.deepEqual(calls,['makemkv']);
  assert.match(path.basename(result.jobRoot),/^Disc 02 - E05 onwards - /);
  assert.equal(await fs.readFile(path.join(result.jobRoot,'MKV','title01.mkv'),'utf8'),'partially ripped title');
  assert.deepEqual(await fs.readdir(path.join(root,'work','State')),[]);
}));
test('process runner aborts a running subprocess',async()=>{
  const controller=new AbortController();
  const output=runProcess(process.execPath,['-e','console.log("started");setInterval(()=>{},1000);'],{signal:controller.signal,timeout:5000,onLine:line=>{if(line==='started')controller.abort();}});
  await assert.rejects(output,err=>err.name==='AbortError');
});
