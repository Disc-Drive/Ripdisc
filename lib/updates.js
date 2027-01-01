'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const REPO = 'Disc-Drive/Ripdisc';
const BASE = 'https://api.github.com/repos/' + REPO;
const RELEASE_DOWNLOAD = 'https://github.com/' + REPO + '/releases/download/';
const TAG = /^ripdisc-terminal-v(\d+\.\d+\.\d+)-[a-f0-9]{7,40}$/;
function versionParts(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  return version.split('.').map(Number);
}
function compareVersions(a,b) {
  const x=versionParts(a), y=versionParts(b);
  if (!x || !y) throw new Error('Invalid Ripdisc version.');
  for (let i=0;i<3;i++) if(x[i]!==y[i]) return x[i]-y[i];
  return 0;
}
function packageFor(version, platform, portable = false) {
  if (platform === 'win32') return {name:'Ripdisc-'+version+'-windows-'+(portable?'portable':'setup')+'.exe', checksum:'SHA256SUMS-windows.txt'};
  if (platform === 'linux') return {name:'Ripdisc-'+version+'-linux-x64.'+(portable?'AppImage':'deb'),checksum:'SHA256SUMS-linux.txt'};
  throw new Error('Updates are available for Windows and Linux.');
}

function chooseUpdate(releases, current, platform, portable) {
  const candidates=[];
  for (const release of releases) {
    const match = TAG.exec(release.tag_name || '');
    if (!match || release.draft || !release.prerelease || compareVersions(match[1],current)<=0) continue;
    const pkg=packageFor(match[1],platform,portable);
    const asset=(release.assets||[]).find(a=>a.name===pkg.name);
    const checksum=(release.assets||[]).find(a=>a.name===pkg.checksum);
    if (!asset || !checksum || (asset.state && asset.state!=='uploaded') || (checksum.state && checksum.state!=='uploaded')) continue;
    candidates.push({version:match[1],tag:release.tag_name,...pkg,size:asset.size||0});
  }
  return candidates.sort((a,b)=>compareVersions(b.version,a.version))[0] || null;
}
const headers = {'Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'Ripdisc-Updater'};
function ensureResponse(response) {
  if(response.ok)return;
  if(response.status===429 || (response.status===403&&response.headers.get('x-ratelimit-remaining')==='0'))throw new Error('GitHub API rate limit reached. Try again later.');
  if(response.status===404)throw new Error('The public Ripdisc release or package was not found. Try again later.');
  throw new Error('GitHub returned HTTP '+response.status+'. Try again later.');
}
const timedSignal=(signal,ms)=>signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms);
async function checkUpdate(current,platform,portable,{fetcher=fetch,signal}={}) {
  const response=await fetcher(BASE+'/releases?per_page=100',{headers,redirect:'error',signal:timedSignal(signal,30000)});
  ensureResponse(response);
  const releases=await response.json();
  if(!Array.isArray(releases))throw new Error('GitHub returned an invalid release list.');
  return chooseUpdate(releases,current,platform,portable);
}
async function digest(file) {
  const hash=crypto.createHash('sha256');
  for await(const data of createReadStream(file))hash.update(data);
  return hash.digest('hex');
}
async function getAsset(tag,name,fetcher=fetch,abortSignal) {
  if(!TAG.test(tag)||!/^Ripdisc-\d+\.\d+\.\d+-(?:windows-(?:portable|setup)\.exe|linux-x64\.(?:AppImage|deb))$|^SHA256SUMS-(?:windows|linux)\.txt$/.test(name))throw new Error('Invalid release asset.');
  const signal=timedSignal(abortSignal,600000);
  // Use the public browser download endpoint rather than the asset API,
  // which can return metadata instead of binary content without an API token.
  let url=new URL(RELEASE_DOWNLOAD+tag+'/'+name);
  for(let i=0;i<4;i++){
    const response=await fetcher(url.toString(),{headers:{'User-Agent':'Ripdisc-Updater','Accept':'application/octet-stream'},redirect:'manual',signal});
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location');
      if(!location)throw new Error('GitHub returned an invalid asset redirect.');
      try{url=new URL(location,url);}catch{throw new Error('Invalid GitHub asset redirect.');}
      if(url.protocol!=='https:'||url.username||url.password||url.port||!(url.hostname==='github.com'||url.hostname.endsWith('.githubusercontent.com')))throw new Error('Unexpected GitHub asset host.');
      continue;
    }
    ensureResponse(response);
    const type=response.headers.get('content-type')||'';
    if(!response.body||/application\/json|text\/html/i.test(type))throw new Error('GitHub did not return a downloadable asset.');
    return response;
  }
  throw new Error('Too many GitHub asset redirects.');
}
async function downloadFile(tag,name,file,maxBytes,{fetcher=fetch,progress=()=>{},expectedSize=0,signal}={}) {
  const response=await getAsset(tag,name,fetcher,signal);
  let bytes=0;
  const declared=Number(response.headers.get('content-length'))||expectedSize||0;
  if(declared>maxBytes)throw new Error('Release asset exceeds the allowed size.');
  await pipeline(Readable.fromWeb(response.body),new Transform({transform(chunk,encoding,callback){
    bytes+=chunk.length;
    if(bytes>maxBytes)return callback(new Error('Release asset exceeds the allowed size.'));
    progress(bytes,declared);
    callback(null,chunk);
  }}),createWriteStream(file,{flags:'wx'}),{signal});
  if(expectedSize&&bytes!==expectedSize)throw new Error('Download is incomplete.');
}
async function downloadUpdate(update,downloads,options={}) {
  // Candidate originates in public main-process release metadata.
  if(TAG.exec(update.tag)?.[1]!==update.version||!versionParts(update.version)||!/^Ripdisc-\d+\.\d+\.\d+-(?:windows-(?:portable|setup)\.exe|linux-x64\.(?:AppImage|deb))$/.test(update.name)||!/^SHA256SUMS-(?:windows|linux)\.txt$/.test(update.checksum))throw new Error('Invalid update metadata.');
  const root=path.join(downloads,'Ripdisc-updates');
  await fs.mkdir(root,{recursive:true});
  const directory=await fs.mkdtemp(path.join(root,update.version+'-'));
  try {
    const checksumPath=path.join(directory,update.checksum);
    await downloadFile(update.tag,update.checksum,checksumPath,65536,{fetcher:options.fetcher,signal:options.signal});
    const checksum=await fs.readFile(checksumPath,'utf8');
    const entry=checksum.split(/\r?\n/).map(line=>/^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line)).find(match=>match?.[2]===update.name);
    if(!entry)throw new Error('The release checksum does not list this package.');
    const file=path.join(directory,update.name);
    await downloadFile(update.tag,update.name,file,1024*1024*1024,{fetcher:options.fetcher,expectedSize:update.size,progress:options.progress,signal:options.signal});
    if((await digest(file)).toLowerCase()!==entry[1].toLowerCase())throw new Error('Update checksum did not match. The downloaded package was discarded.');
    if(file.endsWith('.AppImage'))await fs.chmod(file,0o755);
    return file;
  }catch(err){await fs.rm(directory,{recursive:true,force:true});throw err;}
}
module.exports={ REPO, BASE, compareVersions, packageFor, chooseUpdate, checkUpdate, getAsset, downloadUpdate };
