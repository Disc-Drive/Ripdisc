'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { runProcess, resolveTool, defaultWorkRoot, driveDevice, ejectDisc } = require('./platform');
const { readEpisodeState, episodeTag, ensureNoOverlap, recordEpisodeRange } = require('./episodes');
const layout = require('./output-layout');

const hashFile = async file => {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};
const quoteWinScp = value => {
  if (/[\r\n]/.test(value)) throw new Error('Invalid line break in NAS configuration.');
  if (/%[^%]+%/.test(value)) throw new Error('WinSCP paths cannot contain paired percent signs because they may be expanded as variables.');
  return '"' + String(value).replace(/"/g, '""') + '"';
};
const quoteSftp = value => {
  if (/[\r\n]/.test(value)) throw new Error('Invalid line break in NAS configuration.');
  return '"' + String(value).replace(/[\\"]/g, '\\$&') + '"';
};
function validateRemote(nas) {
  const host = String(nas.host || '');
  // Do not accept arguments or command text as the server name.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.\-]*$/.test(host) && !/^\[[a-fA-F0-9:]+\]$/.test(host)) throw new Error('Invalid NAS hostname or IP.');
  if (!nas.username || !/^[^\s@/\\\r\n]+$/.test(nas.username) || nas.username.startsWith('-')) throw new Error('Invalid SFTP username.');
  if (!Number.isInteger(nas.port) || nas.port < 1 || nas.port > 65535) throw new Error('Invalid SSH port.');
  return host;
}
function progressFromLine(stage, line) {
  const mkv = /^PRGV:\d+,(\d+),(\d+)/.exec(line);
  const hb = /Encoding:.*?(\d+(?:\.\d+)?)\s*%/i.exec(line);
  if (stage === 'rip' && mkv && Number(mkv[2]) > 0) return Math.min(100, Number(mkv[1]) / Number(mkv[2]) * 100);
  if (stage === 'encode' && hb) return Math.min(100, Number(hb[1]));
  return undefined;
}
function matchingHostKeys(scanOutput, fingerprint) {
  const wanted = /SHA256:([A-Za-z0-9+/]+={0,2})/.exec(fingerprint || '');
  if (!wanted) throw new Error('On Linux, use an OpenSSH SHA256 host key fingerprint.');
  const target = wanted[1].replace(/=+$/, '');
  return scanOutput.split(/\r?\n/).filter(line => {
    const parts = line.trim().split(/\s+/);
    if (line.startsWith('#') || parts.length < 3) return false;
    const hash = crypto.createHash('sha256').update(Buffer.from(parts[2], 'base64')).digest('base64').replace(/=+$/, '');
    return hash === target;
  });
}
async function verifiedLocalCopy(file, destination, log, signal) {
  signal?.throwIfAborted();
  const target = path.join(destination, path.basename(file));
  const sourceHash = await hashFile(file);
  signal?.throwIfAborted();
  try {
    if (await hashFile(target) !== sourceHash) throw new Error('Destination already contains a different file: ' + target);
    log('Already verified: ' + path.basename(file));
    return;
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const partial = target + '.ripdisc-partial';
  await fsp.copyFile(file, partial, fs.constants.COPYFILE_EXCL);
  signal?.throwIfAborted();
  if (await hashFile(partial) !== sourceHash) throw new Error('Checksum mismatch for ' + path.basename(file));
  signal?.throwIfAborted();
  // Never overwrite an existing file, including a file created mid-transfer.
  try { await fsp.link(partial, target); }
  catch (err) {
    if (!['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS'].includes(err.code)) throw err;
    await fsp.copyFile(partial, target, fs.constants.COPYFILE_EXCL);
    if (await hashFile(target) !== sourceHash) throw new Error('Destination checksum mismatch: ' + target);
  }
  await fsp.unlink(partial);
  log('Verified: ' + path.basename(file));
}
async function windowsTransfer(job, directory, jobRoot, run, find, log, probe = false) {
  const nas = job.nas;
  const host = validateRemote(nas);
  const exe = find('winscp', job.tools.winscp);
  let privateKey = nas.privateKey;
  if (!privateKey) {
    const legacy = path.join(os.homedir(), '.ssh', 'pi_drive_ed25519.ppk');
    if (fs.existsSync(legacy)) privateKey = legacy;
  }
  if (privateKey && !fs.existsSync(privateKey)) throw new Error('Configured NAS private key does not exist.');
  const hostKey = nas.hostKey || '*';
  if (hostKey === '*') log('Warning: NAS host key is not pinned. Configure its fingerprint in Settings.');
  const url = 'sftp://' + encodeURIComponent(nas.username) + '@' + host + ':' + nas.port + '/';
  let open = 'open ' + quoteWinScp(url) + ' -hostkey=' + quoteWinScp(hostKey.replace(/SHA256:(?=[A-Za-z0-9+/]{43}=?$)/, '')) + ' -rawsettings AddressFamily=inet';
  if (privateKey) open += ' -privatekey=' + quoteWinScp(privateKey);
  const target = job.destination.replace(/\/+$/, '') + '/';
  const commands = probe && job.probePaths ? job.probePaths.map(p => 'cd ' + quoteWinScp(p)) : ['cd ' + quoteWinScp(target)];
  if(!probe){
    // mkdir can report an error for an existing folder. Ignore only that
    // individual operation, then require cd to succeed before continuing.
    for(const part of job.outputParts||[]){const child=quoteWinScp('./'+part);commands.push('option batch continue','mkdir '+child,'option batch abort','cd '+child);}
    commands.push('lcd '+quoteWinScp(directory),'put -transfer=binary "*.mp4" ./');
  }
  const content = ['option batch abort','option confirm off',open,...commands,'exit'].join('\r\n') + '\r\n';
  const file = path.join(jobRoot, 'winscp.txt');
  await fsp.writeFile(file, '\uFEFF' + content, { mode: 0o600 });
  try {
    const result = await run(exe, ['/ini=nul', '/script=' + file], { onLine: log, ...(probe ? {timeout:30000} : {}) });
    if (result.code !== 0) throw new Error(probe ? 'Unable to open NAS destination: ' + job.destination + '. Check the exact folder and NAS connection in Settings.' : 'WinSCP upload failed (exit ' + result.code + ').');
  } finally { await fsp.rm(file, { force: true }); }
}
async function linuxTransfer(job, directory, jobRoot, run, find, log, probe = false) {
  const nas = job.nas;
  const host = validateRemote(nas);
  const exe = find('sftp', job.tools.sftp);
  const args = ['-b', '-', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-P', String(nas.port)];
  if (nas.privateKey) {
    if (/\.ppk$/i.test(nas.privateKey)) throw new Error('Linux OpenSSH requires an OpenSSH-format private key, not a PuTTY PPK file. Set the Linux key in Settings.');
    if (!fs.existsSync(nas.privateKey)) throw new Error('Configured NAS private key does not exist.');
    args.push('-i', nas.privateKey, '-oIdentitiesOnly=yes');
  }
  if (nas.hostKey && nas.hostKey !== '*') {
    const scan = await run(find('sshkeyscan'), ['-T','8','-p', String(nas.port), host.replace(/^\[|\]$/g,'')], { timeout: 15000 });
    const matches = matchingHostKeys(scan.stdout, nas.hostKey);
    if (!matches.length) throw new Error('NAS host key fingerprint did not match. Check the fingerprint in Settings.');
    const known = path.join(jobRoot, 'known_hosts');
    await fsp.writeFile(known, matches.join('\n') + '\n', { mode: 0o600 });
    args.push('-oUserKnownHostsFile=' + known, '-oGlobalKnownHostsFile=/dev/null');
  }
  args.push(nas.username + '@' + host);
  const target=quoteSftp(job.destination.replace(/\/+$/, '') + '/');
  const commands=probe && job.probePaths ? job.probePaths.map(p => 'cd '+quoteSftp(p)) : ['cd '+target];
  if(!probe){
    for(const part of job.outputParts||[]){const child=quoteSftp('./'+part);commands.push('-mkdir '+child,'cd '+child);}
    commands.push('lcd '+quoteSftp(directory),'put *.mp4');
  }
  const batch=[...commands,'bye'].join('\n')+'\n';
  const result = await run(exe, args, { input: batch, onLine: log, ...(probe ? {timeout:30000} : {}) });
  if (result.code !== 0) throw new Error(probe ? 'Unable to open NAS destination: ' + job.destination + '. Check the exact folder and NAS connection in Settings.' : 'SFTP upload failed. Check the SSH key, host fingerprint/known_hosts, NAS path and activity log.');
}
async function runRip(job, hooks = {}, options = {}) {
  const platform = options.platform || process.platform;
  const signal=options.signal;
  const invoke = options.run || runProcess;
  // AbortSignal kills each active media/SFTP subprocess without delaying app
  // shutdown. Do not start another process after a cancellation.
  const check=()=>signal?.throwIfAborted();
  const run=async(command,args,opts={})=>{
    check();
    const result=await invoke(command,args,{...opts,signal});
    check();
    return result;
  };
  const find = options.find || ((key, configured) => resolveTool(key, configured, platform));
  const eject = options.eject || (id => ejectDisc(id, platform, run));
  const log = line => hooks.log?.(String(line) + '\n');
  let current = 'scan', jobRoot, encoder, outputFolder;
  const stage = (name, message, progress) => { check(); current = name; hooks.status?.({ state: 'running', stage: name, message, progress }); log('[ ' + name.toUpperCase() + ' ] ' + message); };
  const toolLine = line => { const p = progressFromLine(current, line); if (p !== undefined) hooks.status?.({ state:'running', stage:current, message:current === 'rip' ? 'Reading disc' : 'Encoding current title', progress:p }); log(line); };
  try {
    stage('scan', 'Checking disc and required tools');
    const makemkv = find('makemkv', job.tools.makemkv);
    const handbrake = find('handbrake', job.tools.handbrake);
    if (job.destinationType === 'nas') {
      validateRemote(job.nas);
      if(platform==='win32')quoteWinScp(job.discName);
      find(platform === 'win32' ? 'winscp' : 'sftp', platform === 'win32' ? job.tools.winscp : job.tools.sftp);
      if (platform === 'linux' && /\.ppk$/i.test(job.nas.privateKey || '')) throw new Error('Select an OpenSSH-format private key for Linux SFTP in Settings.');
    } else await fsp.mkdir(job.destination, { recursive: true });
    const work = job.workRoot || defaultWorkRoot(platform);
    const stateRoot = path.join(work, 'State');
    const jobsDir = path.join(work, 'Jobs');
    await fsp.mkdir(stateRoot, { recursive: true });
    await fsp.mkdir(jobsDir, { recursive: true });
    let episode = 1, episodeState, firstEpisode, tracking;
    if (job.isTV) {
      episodeState = await readEpisodeState(job, work, platform);
      const recorded = episodeState.state.discs[String(job.discNumber ?? 1)];
      episode = job.startingEpisode ?? recorded?.firstEpisode ?? episodeState.state.nextEpisode;
      firstEpisode = episode;
      ensureNoOverlap(episodeState.state, job.discNumber ?? 1, firstEpisode, firstEpisode);
      log('Season ' + job.season + ' · Disc ' + (job.discNumber ?? 1) + ' · Starting at ' + episodeTag(job.season,episode));
    }
    // Keep every attempt identifiable by title, season and starting episode,
    // instead of anonymous rip-* folders. The unique suffix protects retries.
    const workParts=layout.parts(job,firstEpisode,null,{working:true});
    const jobParent=path.join(jobsDir,...(job.isTV?workParts.slice(0,-1):workParts));
    const prefix=job.isTV?workParts.at(-1)+' - ':'Run - ';
    await fsp.mkdir(jobParent,{recursive:true});
    jobRoot=await fsp.mkdtemp(path.join(jobParent,prefix));
    let mkvDir=path.join(jobRoot,'MKV'),mp4Dir=path.join(jobRoot,'Final');
    await fsp.mkdir(mkvDir);await fsp.mkdir(mp4Dir);
    log('Title: '+job.discName);
    log('Destination root: '+job.destination);
    log('Working directory: '+jobRoot);
    if(job.destinationType==='nas'){
      stage('scan','Checking NAS destination');
      const transfer=platform==='win32'?windowsTransfer:linuxTransfer;
      await transfer(job,mp4Dir,jobRoot,run,find,log,true);
      log('NAS destination verified: '+job.destination);
    }
    stage('rip', 'Reading the selected disc with MakeMKV');
    const ripped = await run(makemkv, ['--robot','--progress=-same','--minlength=' + job.minLengthSeconds,'mkv','dev:' + driveDevice(job.driveLetter, platform),'all',mkvDir], { onLine: toolLine });
    if (ripped.code !== 0) throw new Error('MakeMKV failed (exit ' + ripped.code + ').');
    const mkvFiles = (await fsp.readdir(mkvDir, { withFileTypes:true })).filter(f => f.isFile() && /\.mkv$/i.test(f.name)).map(f => f.name).sort((a,b) => a.localeCompare(b,undefined,{numeric:true}));
    if (!mkvFiles.length) throw new Error('MakeMKV produced no MKV files. Check the disc type and minimum title length.');
    const lastEpisode=job.isTV?firstEpisode+mkvFiles.length-1:undefined;
    if(job.isTV){
      ensureNoOverlap(episodeState.state,job.discNumber??1,firstEpisode,lastEpisode);
      log('Episode range: '+episodeTag(job.season,firstEpisode)+'–'+episodeTag(job.season,lastEpisode));
      const suffix=path.basename(jobRoot).slice(prefix.length);
      const rangedRoot=path.join(jobParent,layout.discFolder(job.discNumber??1,firstEpisode,lastEpisode)+' - '+suffix);
      try{
        await fsp.rename(jobRoot,rangedRoot);
        jobRoot=rangedRoot;
        mkvDir=path.join(jobRoot,'MKV');mp4Dir=path.join(jobRoot,'Final');
        log('Working directory: '+jobRoot);
      }catch(err){log('Warning: could not rename working directory: '+err.message);}
    }
    const outputParts=layout.parts(job,firstEpisode,lastEpisode);
    outputFolder=(job.destinationType==='nas'?path.posix:path).join(job.destination,...outputParts);
    log('Output folder: '+outputFolder);
    hooks.status?.({state:'running',stage:'rip',message:'Disc titles scanned',outputFolder});
    if(job.destinationType==='local')await fsp.mkdir(outputFolder,{recursive:true});
    encoder = job.encoder;
    if (encoder === 'auto') {
      try { const gpu = await run('nvidia-smi', ['-L'], { timeout: 5000 }); encoder = gpu.code === 0 && /GPU/i.test(gpu.stdout) ? 'nvenc_h265' : 'x265'; }
      catch { encoder = 'x265'; }
    }
    stage('encode', 'Encoding ' + mkvFiles.length + ' title(s) with ' + (encoder === 'nvenc_h265' ? 'NVIDIA NVENC' : 'CPU HEVC'));
    const outputs = [];
    for (const [index, mkv] of mkvFiles.entries()) {
      let name;
      if (job.isTV) name = job.discName + ' ' + episodeTag(job.season,episode) + '.mp4';
      else name = job.discName + (index ? ' - Title ' + String(index + 1).padStart(2,'0') : '') + '.mp4';
      const output = path.join(mp4Dir, name);
      log('Encoding ' + (index + 1) + '/' + mkvFiles.length + ': ' + name);
      const encode = async enc => run(handbrake, ['-i',path.join(mkvDir,mkv),'-o',output,'--encoder',enc,'--quality','18','--vfr','--width','1920','--height','1080','--keep-display-aspect','--audio','1','--subtitle','scan','--markers'], { onLine: toolLine });
      check();
      let result = await encode(encoder);
      if (result.code !== 0 && encoder === 'nvenc_h265' && job.encoder === 'auto') {
        log('NVENC failed. Retrying with the software HEVC encoder.');
        await fsp.rm(output, { force:true });
        encoder = 'x265'; result = await encode(encoder);
      }
      if (result.code !== 0 || !(await fsp.stat(output).catch(() => null))?.size) throw new Error('HandBrake failed on ' + mkv + ' (exit ' + result.code + ').');
      outputs.push(output);
      if (job.isTV) episode++;
    }
    stage('transfer', 'Saving output');
    if (job.destinationType === 'nas') {
      if (platform === 'win32') await windowsTransfer({...job,outputParts},mp4Dir,jobRoot,run,find,log);
      else await linuxTransfer({...job,outputParts},mp4Dir,jobRoot,run,find,log);
      log('SFTP transfer reported success. Remote checksum was not independently verified.');
    } else for (const file of outputs) await verifiedLocalCopy(file,outputFolder,log,signal);
    check();
    if (job.isTV) {
      tracking = await recordEpisodeRange(job,work,platform,firstEpisode,episode-1,log);
      log('Disc ' + tracking.discNumber + ' recorded. Next episode: ' + tracking.nextEpisode);
    }
    check();
    await fsp.rm(jobRoot,{recursive:true,force:true}); jobRoot = undefined;
    // Remove only empty staging parents, leaving failed attempts and other
    // jobs in the named folder untouched.
    for(let dir=jobParent;dir!==jobsDir;dir=path.dirname(dir)){try{await fsp.rmdir(dir);}catch{break;}}
    check();
    try { await eject(job.driveLetter); } catch (err) { log('Warning: could not eject disc: ' + err.message); }
    hooks.status?.({state:'complete',stage:'complete',message:tracking ? 'Disc ' + tracking.discNumber + ' complete · Next episode ' + tracking.nextEpisode : 'Rip complete',progress:100,tracking,outputFolder});
    return { ok:true, files:outputs.map(file => path.basename(file)), tracking, outputFolder };
  } catch (err) {
    const canceled=Boolean(signal?.aborted);
    const message=canceled?'Rip stopped.':err.message;
    log(canceled?message:'ERROR: '+message);
    if(jobRoot)log('Working files retained: '+jobRoot);
    hooks.status?.({state:'failed',stage:current,message,outputFolder});
    return {ok:false,canceled,error:message,jobRoot,outputFolder};
  }
}
module.exports = { runRip, verifiedLocalCopy, progressFromLine, matchingHostKeys, quoteSftp, quoteWinScp, validateRemote, windowsTransfer, linuxTransfer };
