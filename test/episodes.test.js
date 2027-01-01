'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {episodeProgress,recordEpisodeRange}=require('../lib/episodes');
const {runRip}=require('../lib/ripper');
const {validateJob}=require('../lib/workflow');

async function fixture(fn) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-episodes-'));
  try { await fn(root); } finally { await fs.rm(root,{recursive:true,force:true}); }
}
const key={discName:'Test Series',season:2,discNumber:1};
test('legacy counter migrates, disc ranges persist, repeat disc suggests its original start, season is independent',()=>fixture(async root=>{
  await fs.mkdir(path.join(root,'State'));
  await fs.writeFile(path.join(root,'State','Test Series_S02.txt'),'4\n');
  assert.equal((await episodeProgress(key,root)).suggestedEpisode,5);
  await recordEpisodeRange(key,root,process.platform,5,8);
  const repeat=await episodeProgress(key,root);
  assert.equal(repeat.suggestedEpisode,5);
  assert.equal(repeat.recorded.lastEpisode,8);
  assert.equal((await episodeProgress({...key,discNumber:2},root)).suggestedEpisode,9);
  assert.equal((await episodeProgress({...key,season:3},root)).suggestedEpisode,1);
  assert.equal((await fs.readFile(path.join(root,'State','Test Series_S02.txt'),'utf8')).trim(),'8');
  await assert.rejects(recordEpisodeRange({...key,discNumber:2},root,process.platform,7,9),/overlaps/);
}));
test('anime series uses season/disc/episode; movie modes remain non-episodic',()=>{
  const config={nas:{},tools:{}};
  const base={discName:'Test',driveLetter:'D',localPath:'C:\\Media',season:'2',discNumber:'3',startingEpisode:'7',minLength:'10'};
  for(const mode of ['tv','anime-series']){
    const job=validateJob({...base,mode},config,'win32');
    assert.equal(job.isTV,true);assert.equal(job.discNumber,3);assert.equal(job.startingEpisode,7);assert.equal(job.season,2);
  }
  assert.equal(validateJob({...base,mode:'anime-movie'},config,'win32').isTV,false);
  for(const invalid of [{discNumber:0},{startingEpisode:0},{season:0},{startingEpisode:1.5}]) assert.throws(()=>validateJob({...base,mode:'tv',...invalid},config,'win32'));
});
test('two discs continue numbering after explicit start; failed transfer never advances',()=>fixture(async root=>{
  const base={...key,driveLetter:'/dev/sr0',destinationType:'local',destination:path.join(root,'dest'),isTV:true,mode:'anime-series',minLengthSeconds:600,nas:{},tools:{},workRoot:root,encoder:'x265'};
  const adapter={platform:'linux',find:key=>key,eject:async()=>{},run:async(cmd,args)=>{
    if(cmd==='makemkv') for(const n of [2,10,1]) await fs.writeFile(path.join(args.at(-1),'title'+n+'.mkv'),'test source');
    if(cmd==='handbrake') await fs.writeFile(args[args.indexOf('-o')+1],'encoded');
    return {code:0,stdout:''};
  }};
  const first=await runRip({...base,startingEpisode:5},{},adapter);
  assert.equal(first.ok,true);
  assert.deepEqual(first.files,['Test Series S02E05.mp4','Test Series S02E06.mp4','Test Series S02E07.mp4']);
  assert.equal(first.outputFolder,path.join(root,'dest','Test Series','Season 02','Disc 01 - E05-E07'));
  assert.deepEqual((await fs.readdir(first.outputFolder)).sort(),first.files);
  const second=await runRip({...base,discNumber:2},{},adapter);
  assert.equal(second.ok,true);
  assert.deepEqual(second.files,['Test Series S02E08.mp4','Test Series S02E09.mp4','Test Series S02E10.mp4']);
  assert.equal(second.outputFolder,path.join(root,'dest','Test Series','Season 02','Disc 02 - E08-E10'));
  assert.equal((await episodeProgress({...key,discNumber:3},root)).suggestedEpisode,11);
  const conflict=path.join(root,'dest','Test Series','Season 02','Disc 03 - E11-E13');
  await fs.mkdir(conflict,{recursive:true});
  await fs.writeFile(path.join(conflict,'Test Series S02E11.mp4'),'existing content');
  const third=await runRip({...base,discNumber:3},{},adapter);
  assert.equal(third.ok,false);
  assert.equal(path.dirname(third.jobRoot),path.join(root,'Jobs','Test Series','Season 02'));
  assert.match(path.basename(third.jobRoot),/^Disc 03 - E11-E13 - /);
  assert.deepEqual((await fs.readdir(path.join(third.jobRoot,'Final'))).sort(),['Test Series S02E11.mp4','Test Series S02E12.mp4','Test Series S02E13.mp4']);
  assert.equal((await episodeProgress({...key,discNumber:3},root)).suggestedEpisode,11);
}));
