'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { normalizeDrive, parseWindowsDrives } = require('./platform');
function readConfig(configPath, legacyPath) {
  let data = {};
  const source = fs.existsSync(configPath) ? configPath : legacyPath;
  if (source && fs.existsSync(source)) data = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
  return { ...data, nas: { enabled: false, paths: [], ...data.nas }, tools: { ...data.tools }, driveLetter: data.driveLetter || '', defaultFolder: data.defaultFolder || '', workRoot: data.workRoot || '', encoder: data.encoder || 'auto' };
}
function validateJob(args, config, platform = process.platform) {
  if (!args) throw new Error('Missing job.');
  const id = normalizeDrive(args.driveLetter, platform);
  const p = platform === 'win32' ? path.win32 : path.posix;
  const name = String(args.discName || '').trim();
  // Use portable, Windows-safe titles so the same NAS can be used from both systems.
  if (!name || name.length > 120 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) throw new Error('Enter a valid file name for the title.');
  const destinationType = args.destinationType === 'nas' ? 'nas' : 'local';
  let destination;
  if (destinationType === 'nas') {
    const target = config.nas.paths?.[Number(args.nasIndex)];
    if (!config.nas.enabled || !target || !String(target.path || '').trim()) throw new Error('Choose a configured NAS destination.');
    if (!config.nas.host || !config.nas.username) throw new Error('Set the NAS host and username in Settings.');
    destination = String(target.path);
  } else {
    destination = String(args.localPath || '').trim();
    if (!destination || !p.isAbsolute(destination)) throw new Error('Choose an absolute local output folder.');
  }
  const isTV = args.mode === 'tv';
  const season = isTV ? Number(args.season) : 1;
  const minLength = isTV ? Number(args.minLength) : 60;
  if (!Number.isInteger(season) || season < 1 || season > 99 || !Number.isInteger(minLength) || minLength < 1 || minLength > 180) throw new Error('Enter a valid season and minimum title length.');
  const port = Number(config.nas.port || 22);
  if (destinationType === 'nas' && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid NAS port.');
  const encoder = ['auto','nvenc_h265','x265'].includes(config.encoder) ? config.encoder : 'auto';
  if (config.workRoot && !p.isAbsolute(config.workRoot)) throw new Error('Set an absolute working folder in Settings.');
  return { discName: name, driveLetter: id, destinationType, destination, isTV, season, minLengthSeconds: minLength * 60,
    nas: { host: config.nas.host, username: config.nas.username, port, privateKey: config.nas.privateKey || '', hostKey: config.nas.hostKey || '' },
    tools: config.tools || {}, workRoot: config.workRoot || '', encoder };
}
module.exports = { readConfig, parseDrives: parseWindowsDrives, validateJob };
