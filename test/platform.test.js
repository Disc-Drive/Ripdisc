'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLinuxDrives, normalizeDrive, driveDevice, detectDrives, defaultWorkRoot, toolDefaults } = require('../lib/platform');
const { validateJob } = require('../lib/workflow');
const lsblk = JSON.stringify({ blockdevices: [
  {name:'sda',path:'/dev/sda',type:'disk',size:1000},
  {name:'sr0',path:'/dev/sr0',type:'rom',label:'MOVIE',model:'LG DVD',size:4000000,fstype:'udf'},
  {name:'sr1',path:'/dev/sr1',type:'rom',label:null,model:'EMPTY',size:1073741824},
  {name:'sr2',path:'/dev/sr2',type:'rom',label:null,model:'NEW',size:0}
]});
test('Linux parses optical drives only and respects udev empty-tray state',()=>{
  const list=parseLinuxDrives(lsblk,{'/dev/sr1':{ID_CDROM:'1'},'/dev/sr2':{ID_CDROM:'1',ID_CDROM_MEDIA:'1'}});
  assert.deepEqual(list.map(d=>[d.letter,d.loaded]),[['/dev/sr0',true],['/dev/sr1',false],['/dev/sr2',true]]);
});
test('Linux enumeration calls lsblk and udev and handles absent udev',async()=>{
  const calls=[];
  const list=await detectDrives('linux',async(cmd,args)=>{
    calls.push([cmd,args]);
    if(cmd==='lsblk')return {code:0,stdout:lsblk};
    if(args.includes('--name=/dev/sr1'))return {code:0,stdout:'ID_CDROM=1\n'};
    throw Error('udev unavailable');
  });
  assert.equal(list.length,3);assert.equal(list[1].loaded,false);assert.equal(calls.length,4);
});
test('drive and folder validation is platform-specific',()=>{
  assert.equal(driveDevice('D','win32'),'D:');
  assert.equal(driveDevice('/dev/sr0','linux'),'/dev/sr0');
  assert.throws(()=>normalizeDrive('/dev/sda','linux'));
  assert.throws(()=>normalizeDrive('D','linux'));
  const config={nas:{paths:[]},tools:{}};
  const args={driveLetter:'/dev/sr0',discName:'Movie',destinationType:'local',localPath:'/home/user/media'};
  assert.equal(validateJob(args,config,'linux').destination,'/home/user/media');
  assert.throws(()=>validateJob({...args,localPath:'C:\\Media'},config,'linux'));
  assert.equal(defaultWorkRoot('linux','/home/user'),'/home/user/Rips');
  assert.ok(toolDefaults('linux').makemkv.includes('makemkvcon'));
  const choices=toolDefaults('win32',{ProgramFiles:'C:\\Program Files','ProgramFiles(x86)':'C:\\Program Files (x86)',LOCALAPPDATA:'C:\\Users\\Test\\AppData\\Local'});
  assert.ok(choices.makemkv.includes('C:\\Program Files\\MakeMKV\\makemkvcon.exe'));
  assert.ok(choices.makemkv.includes('C:\\Program Files (x86)\\MakeMKV\\makemkvcon64.exe'));
  assert.ok(choices.handbrake.some(p=>p.includes('WinGet')));
});
