'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { defaultWorkRoot } = require('./platform');

function mediaTitle(value) {
  const name = String(value || '').trim();
  if (!name || name.length > 120 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) throw new Error('Enter a valid file name for the title.');
  return name;
}
function positiveInteger(value, label, max = 9999) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) throw new Error('Enter a valid ' + label + ' (1–' + max + ').');
  return number;
}
function episodic(mode) { return mode === 'tv' || mode === 'anime-series'; }
function episodeTag(season, episode) { return 'S' + String(season).padStart(2,'0') + 'E' + String(episode).padStart(2,'0'); }
function episodeKey(args) {
  return { discName: mediaTitle(args.discName), season: positiveInteger(args.season,'season',99), discNumber: positiveInteger(args.discNumber ?? 1,'disc number',999) };
}
function statePaths(key, workRoot, platform) {
  const root = path.join(workRoot || defaultWorkRoot(platform), 'State');
  const stem = key.discName + '_S' + String(key.season).padStart(2,'0');
  return { root, json:path.join(root,stem+'.episodes.json'), legacy:path.join(root,stem+'.txt') };
}
async function readEpisodeState(args, workRoot, platform = process.platform) {
  const key = episodeKey(args);
  const paths = statePaths(key, workRoot, platform);
  let state = { version:1, nextEpisode:1, discs:{} };
  try {
    const data = JSON.parse(await fs.readFile(paths.json,'utf8'));
    if (data.version !== 1 || !Number.isInteger(data.nextEpisode) || data.nextEpisode < 1 || !data.discs || typeof data.discs !== 'object' || Array.isArray(data.discs)) throw new Error('Invalid episode tracking file: ' + paths.json);
    for (const [disc,range] of Object.entries(data.discs)) {
      if (!/^[1-9]\d{0,2}$/.test(disc) || !Number.isInteger(range?.firstEpisode) || range.firstEpisode < 1 || !Number.isInteger(range.lastEpisode) || range.lastEpisode < range.firstEpisode) throw new Error('Invalid episode tracking file: ' + paths.json);
      data.nextEpisode = Math.max(data.nextEpisode, range.lastEpisode + 1);
    }
    state = data;
  } catch(err) { if (err.code !== 'ENOENT') throw err; }
  try {
    const previous = Number((await fs.readFile(paths.legacy,'utf8')).trim().replace(/^\uFEFF/,''));
    if (!Number.isInteger(previous) || previous < 0) throw new Error('Invalid legacy episode state: ' + paths.legacy);
    state.nextEpisode = Math.max(state.nextEpisode,previous+1);
  } catch(err) { if (err.code !== 'ENOENT') throw err; }
  return { key, paths, state };
}
async function episodeProgress(args, workRoot, platform) {
  const {key,state} = await readEpisodeState(args,workRoot,platform);
  const recorded = state.discs[String(key.discNumber)] || null;
  return { nextEpisode:state.nextEpisode, suggestedEpisode:recorded?.firstEpisode ?? state.nextEpisode, recorded,
    discs:Object.entries(state.discs).map(([disc,range])=>({discNumber:Number(disc),...range})).sort((a,b)=>a.discNumber-b.discNumber) };
}
function ensureNoOverlap(state, discNumber, first, last) {
  for (const [disc,range] of Object.entries(state.discs)) {
    if (Number(disc) !== discNumber && first <= range.lastEpisode && last >= range.firstEpisode) {
      throw new Error('This episode range overlaps recorded disc ' + disc + ' (' + range.firstEpisode + '–' + range.lastEpisode + '). Choose the correct starting episode.');
    }
  }
}
async function recordEpisodeRange(args, workRoot, platform, first, last, log = () => {}) {
  const {key,paths,state} = await readEpisodeState(args,workRoot,platform);
  const range = { firstEpisode:first, lastEpisode:last, completedAt:new Date().toISOString() };
  ensureNoOverlap(state,key.discNumber,range.firstEpisode,range.lastEpisode);
  state.discs[String(key.discNumber)] = range;
  state.nextEpisode = Math.max(state.nextEpisode,last+1);
  await fs.mkdir(paths.root,{recursive:true});
  await fs.writeFile(paths.json+'.tmp',JSON.stringify(state,null,2)+'\n');
  await fs.rename(paths.json+'.tmp',paths.json);
  // Keep the original season counter compatible with previous Ripdisc versions.
  try {
    await fs.writeFile(paths.legacy+'.tmp',String(state.nextEpisode-1)+'\n');
    await fs.rename(paths.legacy+'.tmp',paths.legacy);
  } catch(err) { log('Warning: legacy episode counter could not be updated: ' + err.message); }
  return { discNumber:key.discNumber, firstEpisode:first, lastEpisode:last, nextEpisode:state.nextEpisode, season:key.season };
}
module.exports = { mediaTitle, positiveInteger, episodic, episodeTag, episodeKey, readEpisodeState, episodeProgress, ensureNoOverlap, recordEpisodeRange };
