'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {createWriteStream}=require('node:fs');
const {Readable,Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {resolveTool,runProcess}=require('./platform');

const WINDOWS=[
  {key:'makemkv',label:'MakeMKV',package:'GuinpinSoft.MakeMKV'},
  {key:'handbrake',label:'HandBrake CLI',package:'HandBrake.HandBrake.CLI'},
  {key:'winscp',label:'WinSCP',package:'WinSCP.WinSCP'}
];
const LINUX=[
  {key:'makemkv',label:'MakeMKV'},
  {key:'handbrake',label:'HandBrake CLI',package:'handbrake-cli'},
  {key:'sftp',label:'OpenSSH client',package:'openssh-client'},
  {key:'eject',label:'Disc eject utility',package:'eject'}
];
const MKV={
  base:'https://download.makemkv.com/download/',
  windows:{file:'Setup_MakeMKV_v2.1.0.exe',sha256:'909a02f46f5189d548573b13b12131e2343d02ceeba06f456b2dbf09abafe3dc'},
  oss:{file:'makemkv-oss-2.1.0.tar.gz',sha256:'352123e47030b2445817900f4553940935e973490831e5bae10dc724903f3161'},
  bin:{file:'makemkv-bin-2.1.0.tar.gz',sha256:'4f8b9d23bca6721193faf65be88acfa02513a7a683cb4deaf87cf17170c51b79'}
};
const HANDBRAKE={file:'HandBrakeCLI-1.12.0-win-x86_64.zip',url:'https://github.com/HandBrake/HandBrake/releases/download/1.12.0/HandBrakeCLI-1.12.0-win-x86_64.zip',sha256:'1b2e6b7dbd78e434d681a5171f779358ea0b4b73392fc182804c146bd37af4b7'};
const BUILD_PACKAGES=['build-essential','pkg-config','libc6-dev','libssl-dev','libexpat1-dev','libavcodec-dev','libgl1-mesa-dev','qtbase5-dev','zlib1g-dev'];
function dependencyStatus(config={},platform=process.platform,find=resolveTool,onlyRequired=false){
  const catalog=platform==='win32'?WINDOWS:LINUX;
  return catalog.filter(item=>!onlyRequired || config.nas?.enabled || !['winscp','sftp'].includes(item.key)).map(item=>{
    let executable=null;
    try { executable=find(item.key,config.tools?.[item.key],platform); } catch {}
    return {...item,executable,installed:!!executable};
  });
}
async function downloadChecked(asset,directory,{fetcher=fetch,log=()=>{}}={}){
  const file=path.join(directory,asset.file), partial=file+'.partial';
  log('Downloading '+asset.file);
  try{
    const response=await fetcher(asset.url||MKV.base+asset.file,{signal:AbortSignal.timeout(600000),redirect:'follow'});
    if(!response.ok||!response.body)throw new Error('Official MakeMKV download returned HTTP '+response.status);
    const hash=crypto.createHash('sha256');
    let bytes=0;
    await pipeline(Readable.fromWeb(response.body),new Transform({transform(chunk,encoding,callback){
      bytes+=chunk.length;
      if(bytes>512*1024*1024)return callback(new Error('Unexpectedly large dependency download.'));
      hash.update(chunk);callback(null,chunk);
    }}),createWriteStream(partial,{flags:'wx'}));
    if(hash.digest('hex')!==asset.sha256)throw new Error('SHA-256 verification failed for '+asset.file);
    await fs.rename(partial,file);
    log('Verified '+asset.file);
    return file;
  }catch(err){await fs.rm(partial,{force:true});throw err;}
}
async function installDependencies(config={},options={}){
  config={...config,tools:{...config.tools}};
  const platform=options.platform||process.platform,find=options.find||resolveTool,run=options.run||runProcess;
  const log=options.log||(()=>{}),confirmEula=options.confirmEula||(()=>false);
  const status=()=>dependencyStatus(config,platform,find,options.onlyRequired);
  const initial=status().filter(item=>!item.installed);
  if(!initial.length)return {status:status(),errors:[]};
  const errors=[];
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-tools-'));
  const exec=async(command,args,extra={})=>{
    const result=await run(command,args,{timeout:1800000,onLine:log,...extra});
    if(result.code!==0)throw new Error(path.basename(command)+' failed (exit '+result.code+').');
    return result;
  };
  try{
    if(platform==='win32'){
      let winget;
      try{winget=find('winget',null,platform);}catch{winget='winget.exe';}
      // Package manager validates its vendor installer manifests and hashes.
      for(const item of initial){
        log('Installing '+item.label+'…');
        let error;
        if(winget)try{
          await exec(winget,['install','--id',item.package,'--exact','--source','winget','--accept-source-agreements','--accept-package-agreements','--disable-interactivity','--silent','--no-upgrade']);
        }catch(err){error=err;}
        else error=new Error('Windows Package Manager (winget) is unavailable.');
        if(status().find(s=>s.key===item.key)?.installed)continue;
        if(item.key==='makemkv'){
          // If WinGet cannot install MakeMKV, use the verified vendor installer.
          // Its own interactive installer handles licensing and UAC.
          try{
            const file=await downloadChecked(MKV.windows,temp,{...options,log});
            await exec(file,[]);
            error=null;
          }catch(err){error=err;}
        }
        if(item.key==='handbrake'&&!status().find(s=>s.key===item.key)?.installed&&options.toolsRoot){
          try{
            const file=await downloadChecked(HANDBRAKE,temp,{...options,log});
            const directory=path.join(options.toolsRoot,'HandBrakeCLI');
            await fs.mkdir(directory,{recursive:true});
            await exec('tar.exe',['-xf',file,'-C',directory]);
            const locate=async(dir,depth)=>{
              for(const entry of await fs.readdir(dir,{withFileTypes:true})){
                const file=path.join(dir,entry.name);
                if(entry.isFile()&&entry.name.toLowerCase()==='handbrakecli.exe')return file;
                if(depth&&entry.isDirectory()){const found=await locate(file,depth-1);if(found)return found;}
              }
            };
            const located=await locate(directory,3);
            if(!located)throw new Error('HandBrakeCLI.exe is absent from the verified archive.');
            config.tools.handbrake=located;error=null;
          }catch(err){error=err;}
        }
        if(!status().find(s=>s.key===item.key)?.installed)errors.push(item.label+': '+(error?.message||'Installer finished but the command could not be located.'));
      }
    }else if(platform==='linux'){
      const needsMkv=initial.some(item=>item.key==='makemkv');
      const packages=[...new Set([...initial.map(item=>item.package).filter(Boolean),...(needsMkv?BUILD_PACKAGES:[])])];
      if(packages.length){
        log('Installing Ubuntu/Kubuntu system packages. Approve the system authentication prompt.');
        try{
          await exec('pkexec',['/usr/bin/apt-get','update']);
          await exec('pkexec',['/usr/bin/apt-get','install','-y',...packages]);
        }catch(err){errors.push('System dependencies: '+err.message);}
      }
      if(needsMkv&&!status().find(s=>s.key==='makemkv')?.installed){
        try{
          const oss=await downloadChecked(MKV.oss,temp,{...options,log});
          const bin=await downloadChecked(MKV.bin,temp,{...options,log});
          await exec('tar',['-xzf',oss,'-C',temp]);
          await exec('tar',['-xzf',bin,'-C',temp]);
          const ossDir=path.join(temp,'makemkv-oss-2.1.0'),binDir=path.join(temp,'makemkv-bin-2.1.0');
          const eula=path.join(binDir,'src','eula_en_linux.txt');
          if(!await confirmEula(eula))throw new Error('MakeMKV license was not accepted.');
          await fs.mkdir(path.join(binDir,'tmp'),{recursive:true});
          await fs.writeFile(path.join(binDir,'tmp','eula_accepted'),'accepted\n');
          log('Building official MakeMKV sources…');
          await exec(path.join(ossDir,'configure'),[],{cwd:ossDir});
          await exec('make',['-j',String(Math.max(1,Math.min(os.cpus().length,4)))],{cwd:ossDir});
          await exec('pkexec',['/usr/bin/make','-C',ossDir,'install']);
          await exec('make',[],{cwd:binDir});
          await exec('pkexec',['/usr/bin/make','-C',binDir,'install']);
        }catch(err){errors.push('MakeMKV: '+err.message);}
      }
    }else errors.push('Automatic setup supports Windows and Ubuntu/Kubuntu.');
  }finally{await fs.rm(temp,{recursive:true,force:true});}
  const remaining=status();
  for(const item of remaining.filter(s=>!s.installed))if(!errors.some(err=>err.startsWith(item.label+':')))errors.push(item.label+': still missing.');
  return {status:remaining,errors};
}
module.exports={dependencyStatus,installDependencies,downloadChecked,WINDOWS,LINUX,MKV,HANDBRAKE};
