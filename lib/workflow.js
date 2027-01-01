'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { normalizeDrive, parseWindowsDrives } = require('./platform');
const { mediaTitle, positiveInteger, episodic } = require('./episodes');
const { migrateAnimeDestinations } = require('./destinations');
function readConfig(configPath, legacyPath, { persistMigration = false } = {}) {
  let data = {};
  const source = fs.existsSync(configPath) ? configPath : legacyPath;
  if (source && fs.existsSync(source)) data = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
  const originalNas = { enabled: false, paths: [], ...data.nas };
  const nas = migrateAnimeDestinations(originalNas);
  if (persistMigration && source === configPath && nas !== originalNas) {
    const temp = configPath + '.migration.tmp';
    try {
      fs.writeFileSync(temp,JSON.stringify({...data,nas},null,2),{mode:0o600});
      fs.renameSync(temp,configPath);
    } catch (err) {
      // The destinations still work in memory if the settings file is read-only.
      try { fs.rmSync(temp,{force:true}); } catch {}
    }
  }
  return { ...data, nas, tools: { ...data.tools }, driveLetter: data.driveLetter || '', defaultFolder: data.defaultFolder || '', workRoot: data.workRoot || '', encoder: data.encoder || 'auto' };
}
function validateJob(args, config, platform = process.platform) {
  if (!args) throw new Error('Missing job.');
  const id = normalizeDrive(args.driveLetter, platform);
  const p = platform === 'win32' ? path.win32 : path.posix;
  const name = mediaTitle(args.discName);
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
  const mode = args.mode || 'movie';
  if (!['movie','tv','anime-movie','anime-series'].includes(mode)) throw new Error('Choose a content type.');
  const isTV = episodic(mode);
  const season = isTV ? positiveInteger(args.season,'season',99) : 1;
  const discNumber = isTV ? positiveInteger(args.discNumber ?? 1,'disc number',999) : 1;
  const startingEpisode = isTV && args.startingEpisode != null ? positiveInteger(args.startingEpisode,'starting episode') : null;
  const minLength = isTV ? positiveInteger(args.minLength,'minimum title length',180) : 60;
  const port = Number(config.nas.port || 22);
  if (destinationType === 'nas' && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid NAS port.');
  const encoder = ['auto','nvenc_h265','x265'].includes(config.encoder) ? config.encoder : 'auto';
  if (config.workRoot && !p.isAbsolute(config.workRoot)) throw new Error('Set an absolute working folder in Settings.');
  return { discName: name, driveLetter: id, destinationType, destination, mode, isTV, season, discNumber, startingEpisode, minLengthSeconds: minLength * 60,
    nas: { host: config.nas.host, username: config.nas.username, port, discFolders:config.nas.discFolders!==false, privateKey: config.nas.privateKey || '', hostKey: config.nas.hostKey || '' },
    tools: config.tools || {}, workRoot: config.workRoot || '', encoder };
}
module.exports = { readConfig, parseDrives: parseWindowsDrives, validateJob };
