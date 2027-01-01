'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { runProcess, resolveTool } = require('./platform');
const { validateRemote, quoteWinScp, windowsTransfer, linuxTransfer } = require('./ripper');

const fingerprintPattern = /^(?:(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) [0-9]+ )?SHA256:[A-Za-z0-9+/]{43}=?$/;
function validateFingerprint(key) {
  if (!fingerprintPattern.test(key || '')) throw new Error('Enter a valid SHA256 host key fingerprint or detect the NAS key first.');
  return key.replace(/=$/, '');
}
function scanKeys(output) {
  const keys = [];
  for (const line of output.split(/\r?\n/)) {
    const [, type, blob] = line.trim().split(/\s+/);
    if (!blob || !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))$/.test(type)) continue;
    const buffer = Buffer.from(blob, 'base64');
    // SSH keyscan emits the public key blob, not a hash or private key.
    if (buffer.length < 4 || buffer.readUInt32BE(0) !== type.length || buffer.subarray(4, 4 + type.length).toString() !== type) continue;
    const digest = 'SHA256:' + crypto.createHash('sha256').update(buffer).digest('base64').replace(/=+$/, '');
    if (!keys.some(k => k.fingerprint === digest)) keys.push({ algorithm: type, fingerprint: digest });
  }
  return keys.sort((a,b) => Number(b.algorithm === 'ssh-ed25519') - Number(a.algorithm === 'ssh-ed25519'));
}
function winScpKeys(log) {
  // Only read WinSCP's own host-key log record, never server-supplied text.
  const lines = log.split(/\r?\n/);
  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^\.\s+\d{4}-\d{2}-\d{2}\s+\S+\s+Host key fingerprint is:\s*$/i.test(lines[i])) continue;
    const record = /^\.\s+\d{4}-\d{2}-\d{2}\s+\S+\s+(.+)$/.exec(lines[i+1]);
    if (!record) continue;
    const value = record[1].trim();
    const match = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))\s+(\d+)\s+(?:SHA256:)?([A-Za-z0-9+/]{43}=?)(?:,|$)/.exec(value.startsWith('Verifying host key ') ? value.split(' with fingerprints ').at(-1) : value);
    if (match) return [{algorithm:match[1],fingerprint:validateFingerprint(match[1]+' '+match[2]+' SHA256:'+match[3])}];
  }
  return [];
}
function optionsFor(options) {
  const platform = options.platform || process.platform;
  const find = options.find || ((key, configured) => resolveTool(key, configured, platform));
  const run = async (exe, args, params = {}) => {
    options.signal?.throwIfAborted();
    const result = await (options.run || runProcess)(exe,args,{...params,signal:options.signal});
    options.signal?.throwIfAborted();
    return result;
  };
  return {platform,find,run};
}
async function discoverNas(nas, tools = {}, options = {}) {
  const host = validateRemote({...nas,username:'ripdisc-scan'});
  const {platform,find,run} = optionsFor(options);
  if (platform === 'win32') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-keyscan-'));
    try {
      const script = path.join(dir,'scan.txt'), log = path.join(dir,'scan.log');
      // A fresh WinSCP configuration, no credentials, no accept-new or wildcard.
      // Batch abort stops on the unknown host *before* authentication.
      const open = 'open '+quoteWinScp('sftp://ripdisc-scan@'+host+':'+nas.port+'/')+' -timeout=10 -rawsettings AddressFamily=inet TryAgent=0 AuthGSSAPI=0 AuthKI=0';
      await fs.writeFile(script,'\uFEFF'+['option batch abort','option confirm off',open,'exit'].join('\r\n')+'\r\n',{mode:0o600});
      await run(find('winscp',tools.winscp),['/ini=nul','/log='+log,'/script='+script],{timeout:20000});
      const keys = winScpKeys(await fs.readFile(log,'utf8').catch(()=> ''));
      if (!keys.length) throw new Error('WinSCP could not detect an SSH host key. Check the NAS host, SSH port, SFTP service and WinSCP installation.');
      return keys;
    } finally {await fs.rm(dir,{recursive:true,force:true});}
  }
  const result = await run(find('sshkeyscan'),['-T','8','-p',String(nas.port),host.replace(/^\[|\]$/g,'')],{timeout:15000});
  const keys = scanKeys(result.stdout);
  if (!keys.length) throw new Error('No SSH host key detected. Check the NAS host, SSH port and SFTP service.');
  return keys;
}
async function testNas(nas, tools = {}, options = {}) {
  validateRemote(nas);
  const hostKey = validateFingerprint(nas.hostKey);
  const {platform,find,run} = optionsFor(options);
  // Test using exactly the same strict SSH client and key selection as a rip.
  const destinations = (nas.paths || []).map(p => String(p.path || '').trim()).filter(Boolean);
  if (!destinations.length) destinations.push('/');
  if (destinations.some(p=>!p.startsWith('/') || /[\r\n]/.test(p))) throw new Error('NAS destinations must be absolute remote folders.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'ripdisc-nas-test-'));
  try {
    const transfer = platform === 'win32' ? windowsTransfer : linuxTransfer;
    const lines = [];
    const log = line => { lines.push(String(line)); if (lines.length > 30) lines.shift(); };
    try {
      await transfer({nas:{...nas,hostKey},tools,destination:destinations[0],probePaths:destinations},root,root,run,find,log,true);
    } catch (err) {
      options.signal?.throwIfAborted();
      throw new Error(err.message + (lines.length ? '\n' + lines.join('\n').slice(-2000) : ''));
    }
    return {count:(nas.paths || []).filter(p=>String(p.path || '').trim()).length};
  } finally {await fs.rm(root,{recursive:true,force:true});}
}
module.exports = { discoverNas, testNas, scanKeys, winScpKeys, validateFingerprint };
