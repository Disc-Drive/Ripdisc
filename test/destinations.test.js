'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {migrateAnimeDestinations,isDestinationFor}=require('../lib/destinations');
const {readConfig,validateJob}=require('../lib/workflow');
const root='/srv/media/Home/Plex Folders';
const legacy={enabled:true,host:'nas',username:'user',paths:[{name:'Movies',path:root+'/Movies'},{name:'TV',path:root+'/TV Shows'},{name:'Criterion Collection',path:root+'/Criterion Collection'}]};
test('upgrade adds confirmed nested anime folders and preserves existing NAS entries',()=>{
  const next=migrateAnimeDestinations(legacy);
  assert.deepEqual(next.paths.slice(0,3),legacy.paths);
  assert.deepEqual(next.paths.slice(3),[{name:'Anime Movies',path:root+'/Anime/Movies',contentType:'anime-movie'},{name:'Anime Shows',path:root+'/Anime/Shows',contentType:'anime-series'}]);
  assert.equal(migrateAnimeDestinations(next),next);
  for(const [mode,index] of [['anime-movie',3],['anime-series',4]]){
    const job=validateJob({discName:'Title',driveLetter:'D',destinationType:'nas',nasIndex:index,mode,season:1,minLength:10}, {nas:next},'win32');
    assert.equal(job.destination,next.paths[index].path);
  }
});
test('existing custom anime folders are preserved and nested Movies are not confused with regular Movies',()=>{
  const already={name:'Anime Movies',path:'/other/custom-movie'};
  const next=migrateAnimeDestinations({...legacy,paths:[...legacy.paths,already]});
  assert.equal(next.paths[3].path,already.path);
  assert.equal(next.paths[4].path,root+'/Anime/Shows');
  assert.equal(isDestinationFor({name:'Movies',path:root+'/Anime/Movies'},'movie'),false);
  assert.equal(isDestinationFor({name:'Movies',path:root+'/Anime/Movies'},'anime-movie'),true);
});
test('configuration migration persists on an existing profile without disturbing settings',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ripdisc-nas-'));
  try{
    const file=path.join(dir,'config.json');fs.writeFileSync(file,JSON.stringify({nas:legacy,driveLetter:'E',tools:{makemkv:'custom'}}));
    const config=readConfig(file,null,{persistMigration:true});
    assert.equal(config.nas.paths[4].path,root+'/Anime/Shows');
    assert.equal(JSON.parse(fs.readFileSync(file)).nas.paths[3].path,root+'/Anime/Movies');
    assert.equal(config.tools.makemkv,'custom');
    assert.equal(config.driveLetter,'E');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
