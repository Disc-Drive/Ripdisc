'use strict';
const fs = require('node:fs');
const path = require('node:path');

function readConfig(configPath, legacyPath) {
  let data = {};
  const source = fs.existsSync(configPath) ? configPath : legacyPath;
  if (source && fs.existsSync(source)) {
    data = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
  }
  return { ...data, nas: { enabled: false, paths: [], ...data.nas }, tools: { ...data.tools }, driveLetter: data.driveLetter || '', defaultFolder: data.defaultFolder || '' };
}
function parseDrives(output) {
  const parsed = JSON.parse(output.trim().replace(/^\uFEFF/, '') || '[]');
  return (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []).filter(d => /^[A-Za-z]:?$/.test(d.letter || '')).map(d => ({
    letter: d.letter.replace(':', '').toUpperCase(),
    label: String(d.label || ''),
    model: String(d.model || 'Optical drive'),
    loaded: Boolean(d.loaded || d.label)
  }));
}
function validateJob(args, config) {
  if (!args || !/^[A-Za-z]:?$/.test(args.driveLetter || '')) throw new Error('Select a valid optical drive.');
  const name = String(args.discName || '').trim();
  if (!name || name.length > 120 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name) || name === '.' || name === '..') throw new Error('Enter a valid Windows file name for the title.');
  const destinationType = args.destinationType === 'nas' ? 'nas' : 'local';
  let destination;
  if (destinationType === 'nas') {
    const target = config.nas.paths?.[Number(args.nasIndex)];
    if (!config.nas.enabled || !target || !String(target.path || '').trim()) throw new Error('Choose a configured NAS destination.');
    if (!config.nas.host || !config.nas.username) throw new Error('Set the NAS host and username in Settings.');
    destination = String(target.path);
  } else {
    destination = String(args.localPath || '').trim();
    if (!destination || !path.win32.isAbsolute(destination)) throw new Error('Choose an absolute local output folder.');
  }
  const isTV = args.mode === 'tv';
  const season = isTV ? Number(args.season) : 1;
  const minLength = isTV ? Number(args.minLength) : 60;
  if (!Number.isInteger(season) || season < 1 || season > 99 || !Number.isInteger(minLength) || minLength < 1 || minLength > 180) throw new Error('Enter a valid season and minimum title length.');
  return { discName: name, driveLetter: args.driveLetter.replace(':', '').toUpperCase(), destinationType, destination, isTV, season, minLengthSeconds: minLength * 60,
    nas: { host: config.nas.host, username: config.nas.username, port: config.nas.port || 22, privateKey: config.nas.privateKey || '', hostKey: config.nas.hostKey || '' },
    tools: config.tools || {} };
}
module.exports = { readConfig, parseDrives, validateJob };
