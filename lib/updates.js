'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const REPO = 'Disc-Drive/Ripdisc';
const BASE = 'https://api.github.com/repos/' + REPO;
const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';
class AuthRequired extends Error {
  constructor(message='GitHub access is required for the private Ripdisc repository.') { super(message);this.name='AuthRequired'; }
}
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
const validId=id=>Number.isSafeInteger(id)&&id>0;
function chooseUpdate(releases, current, platform, portable) {
  const candidates=[];
  for (const release of releases) {
    const match = /^ripdisc-terminal-v(\d+\.\d+\.\d+)-[a-f0-9]{7,40}$/.exec(release.tag_name || '');
    if (!match || release.draft || !release.prerelease || compareVersions(match[1],current)<=0) continue;
    const pkg=packageFor(match[1],platform,portable);
    const asset=(release.assets||[]).find(a=>a.name===pkg.name);
    const checksum=(release.assets||[]).find(a=>a.name===pkg.checksum);
    if (!asset || !checksum || !validId(asset.id) || !validId(checksum.id)) continue;
    candidates.push({version:match[1],tag:release.tag_name,...pkg,assetId:asset.id,checksumId:checksum.id,size:asset.size||0});
  }
  return candidates.sort((a,b)=>compareVersions(b.version,a.version))[0] || null;
}
function headers(token,accept='application/vnd.github+json') {
  return {'Accept':accept,'X-GitHub-Api-Version':'2022-11-28','User-Agent':'Ripdisc-Updater',...(token?{Authorization:'Bearer '+token}:{})};
}
function ensureResponse(response) {
  if(response.ok)return;
  if(response.status===403&&response.headers.get('x-ratelimit-remaining')==='0')throw new Error('GitHub API rate limit reached. Try again later.');
  if([401,403,404].includes(response.status))throw new AuthRequired('GitHub denied access to the private Ripdisc repository. Sign in with an account that has repository access.');
  throw new Error('GitHub returned HTTP '+response.status+'. Try again later.');
}
async function checkUpdate(current,platform,portable,token='',fetcher=fetch) {
  const response=await fetcher(BASE+'/releases?per_page=100',{headers:headers(token),redirect:'error',signal:AbortSignal.timeout(30000)});
  ensureResponse(response);
  const releases=await response.json();
  if(!Array.isArray(releases))throw new Error('GitHub returned an invalid release list.');
  return chooseUpdate(releases,current,platform,portable);
}
async function checkWithCredentials(current,platform,portable,candidates,fetcher=fetch) {
  const credentials=[...candidates,{token:'',source:'public'}];
  let authError;
  for(const credential of credentials){
    try {
      return {update:await checkUpdate(current,platform,portable,credential.token,fetcher),credential};
    }catch(err){if(!(err instanceof AuthRequired))throw err;authError=err;}
  }
  throw authError||new AuthRequired();
}
async function digest(file) {
  const hash=crypto.createHash('sha256');
  for await(const data of createReadStream(file))hash.update(data);
  return hash.digest('hex');
}
async function getAsset(id,token,fetcher=fetch,abortSignal) {
  if(!validId(id))throw new Error('Invalid release asset.');
  const signal=abortSignal?AbortSignal.any([abortSignal,AbortSignal.timeout(600000)]):AbortSignal.timeout(600000);
  let response=await fetcher(BASE+'/releases/assets/'+id,{headers:headers(token,'application/octet-stream'),redirect:'manual',signal});
  if([301,302,303,307,308].includes(response.status)){
    const location=response.headers.get('location');
    let url;
    try{url=new URL(location);}catch{throw new Error('Invalid GitHub asset redirect.');}
    if(url.protocol!=='https:'||url.username||url.password||!(url.hostname==='github.com'||url.hostname.endsWith('.githubusercontent.com')))throw new Error('Unexpected GitHub asset host.');
    // GitHub returns a short-lived signed CDN URL. Never forward the private
    // repository credential to the CDN (or any other redirected host).
    response=await fetcher(url.toString(),{headers:{'User-Agent':'Ripdisc-Updater'},redirect:'error',signal});
  }
  ensureResponse(response);
  if(!response.body||response.headers.get('content-type')?.includes('application/json'))throw new Error('GitHub did not return a downloadable asset.');
  return response;
}
async function downloadFile(id,token,file,maxBytes,{fetcher=fetch,progress=()=>{},expectedSize=0,signal}={}) {
  const response=await getAsset(id,token,fetcher,signal);
  let bytes=0;
  const declared=Number(response.headers.get('content-length'))||expectedSize||0;
  if(declared>maxBytes)throw new Error('Release asset exceeds the allowed size.');
  await pipeline(Readable.fromWeb(response.body),new Transform({transform(chunk,encoding,callback){
    bytes+=chunk.length;
    if(bytes>maxBytes)return callback(new Error('Release asset exceeds the allowed size.'));
    progress(bytes,declared);
    callback(null,chunk);
  }}),createWriteStream(file,{flags:'wx'}));
  if(expectedSize&&bytes!==expectedSize)throw new Error('Download is incomplete.');
}
async function downloadUpdate(update,downloads,token='',options={}) {
  // Candidate originates in authenticated main-process release metadata.
  if(!validId(update.assetId)||!validId(update.checksumId)||!versionParts(update.version)||!/^Ripdisc-\d+\.\d+\.\d+-(?:windows-(?:portable|setup)\.exe|linux-x64\.(?:AppImage|deb))$/.test(update.name)||!/^SHA256SUMS-(?:windows|linux)\.txt$/.test(update.checksum))throw new Error('Invalid update metadata.');
  const root=path.join(downloads,'Ripdisc-updates');
  await fs.mkdir(root,{recursive:true});
  const directory=await fs.mkdtemp(path.join(root,update.version+'-'));
  try {
    const checksumPath=path.join(directory,update.checksum);
    await downloadFile(update.checksumId,token,checksumPath,65536,{fetcher:options.fetcher,signal:options.signal});
    const checksum=await fs.readFile(checksumPath,'utf8');
    const entry=checksum.split(/\r?\n/).map(line=>/^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line)).find(match=>match?.[2]===update.name);
    if(!entry)throw new Error('The release checksum does not list this package.');
    const file=path.join(directory,update.name);
    await downloadFile(update.assetId,token,file,1024*1024*1024,{fetcher:options.fetcher,expectedSize:update.size,progress:options.progress,signal:options.signal});
    if((await digest(file)).toLowerCase()!==entry[1].toLowerCase())throw new Error('Update checksum did not match. The downloaded package was discarded.');
    if(file.endsWith('.AppImage'))await fs.chmod(file,0o755);
    return file;
  }catch(err){await fs.rm(directory,{recursive:true,force:true});throw err;}
}
module.exports={ REPO, BASE, TOKEN_PAGE, AuthRequired, compareVersions, packageFor, chooseUpdate, checkUpdate, checkWithCredentials, getAsset, downloadUpdate };
