'use strict';
const path = require('node:path').posix;

// NAS paths use POSIX separators on both desktop platforms.
const ANIME_FOLDERS = {
  'anime-movie': 'Anime/Movies',
  'anime-series': 'Anime/Shows'
};
const aliases = {
  movie: /^(?:movies?|films?)$/i,
  tv: /^(?:tv(?: shows?| series)?|shows?|series)$/i,
  'anime-movie': /^(?:anime\s*(?:movies?|films?)|(?:movies?|films?)\s*anime)$/i,
  'anime-series': /^(?:anime\s*(?:tv(?: shows?)?|shows?|series)|(?:tv(?: shows?)?|shows?|series)\s*anime)$/i
};
const normalize = value => String(value || '').replace(/[_-]/g,' ').replace(/\s+/g,' ').trim();
const validRemote = value => typeof value === 'string' && path.isAbsolute(value) && !/[\r\n\0]/.test(value);
function isDestinationFor(entry, type) {
  if (!entry || !validRemote(entry.path) || !aliases[type]) return false;
  if (entry.contentType) return entry.contentType === type;
  const basename=normalize(path.basename(entry.path));
  const parent=normalize(path.basename(path.dirname(entry.path)));
  if (/^anime$/i.test(parent)) {
    return (type==='anime-movie' && aliases.movie.test(basename)) ||
      (type==='anime-series' && aliases.tv.test(basename));
  }
  const nameType=Object.keys(aliases).find(key=>aliases[key].test(normalize(entry.name)));
  if (nameType) return nameType===type;
  return aliases[type].test(basename);
}
function migrateAnimeDestinations(nas = {}) {
  if (nas.animeDestinationsVersion === 1 || !Array.isArray(nas.paths)) return nas;
  const paths = nas.paths.map(p => ({...p}));
  const existing = Object.fromEntries(Object.keys(ANIME_FOLDERS).map(type=>[type,paths.find(p=>isDestinationFor(p,type))]));
  const movies = paths.find(p=>isDestinationFor(p,'movie'));
  const tv = paths.find(p=>isDestinationFor(p,'tv'));
  const root = movies && tv && path.dirname(movies.path) === path.dirname(tv.path) && path.dirname(movies.path) !== '/' ? path.dirname(movies.path) : null;
  if (!root && !Object.values(existing).every(Boolean)) return nas;
  for (const [type,folder] of Object.entries(ANIME_FOLDERS)) {
    if (existing[type]) existing[type].contentType = type;
    else {
      const destination = path.join(root,folder);
      // Never add a second entry for a folder already configured.
      const prior = paths.find(p=>p.path === destination && !p.contentType);
      if (prior) prior.contentType = type;
      else paths.push({name:folder.replace('/',' '),path:destination,contentType:type});
    }
  }
  return {...nas, paths, animeDestinationsVersion:1};
}
module.exports = { ANIME_FOLDERS, migrateAnimeDestinations, isDestinationFor };
