'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream } = require('node:fs');
const { runProcess } = require('./platform');

const REPO = 'Disc-Drive/Ripdisc';
const RELEASES = 'https://github.com/' + REPO + '/releases';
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
    const match = /^ripdisc-terminal-v(\d+\.\d+\.\d+)-[a-f0-9]{7,40}$/.exec(release.tag_name || '');
    if (!match || release.draft || !release.prerelease || compareVersions(match[1],current)<=0) continue;
    const pkg=packageFor(match[1],platform,portable);
    const names = new Set((release.assets||[]).map(a=>a.name));
    if (!names.has(pkg.name) || !names.has(pkg.checksum)) continue;
    candidates.push({version:match[1],tag:release.tag_name,...pkg});
  }
  return candidates.sort((a,b)=>compareVersions(b.version,a.version))[0] || null;
}
async function checkUpdate(current,platform,portable,run=runProcess) {
  // Use the existing authenticated GitHub CLI session. No secrets are stored,
  // exposed to the renderer, placed in arguments, or included in logs.
  const result = await run('gh',['api','repos/'+REPO+'/releases?per_page=100'],{timeout:30000});
  if(result.code!==0) throw new Error('GitHub authentication or release check failed.');
  const releases=JSON.parse(result.stdout);
  if(!Array.isArray(releases)) throw new Error('GitHub returned an invalid release list.');
  return chooseUpdate(releases,current,platform,portable);
}
async function digest(file) {
  const hash=crypto.createHash('sha256');
  for await(const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}
async function downloadUpdate(update,downloads,run=runProcess) {
  // All update metadata originates from chooseUpdate, never from the renderer.
  const root=path.join(downloads,'Ripdisc-updates');
  await fs.mkdir(root,{recursive:true});
  const directory=await fs.mkdtemp(path.join(root,update.version+'-'));
  try {
    const result=await run('gh',['release','download',update.tag,'--repo',REPO,'--dir',directory,'--pattern',update.name,'--pattern',update.checksum],{timeout:600000});
    if(result.code!==0) throw new Error('GitHub download failed.');
    const checksum=await fs.readFile(path.join(directory,update.checksum),'utf8');
    const entry=checksum.split(/\r?\n/).map(line=>/^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line)).find(match=>match?.[2]===update.name);
    const file=path.join(directory,update.name);
    if(!entry || (await digest(file)).toLowerCase()!==entry[1].toLowerCase()) throw new Error('Update checksum did not match. The downloaded package was discarded.');
    if(file.endsWith('.AppImage')) await fs.chmod(file,0o755);
    return file;
  } catch(err) {
    await fs.rm(directory,{recursive:true,force:true});
    throw err;
  }
}
module.exports={ REPO, RELEASES, compareVersions, packageFor, chooseUpdate, checkUpdate, downloadUpdate };
