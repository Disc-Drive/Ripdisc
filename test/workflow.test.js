'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readConfig, parseDrives, validateJob } = require('../lib/workflow');
const config = { nas: { enabled: true, host: 'nas', username: 'tester', paths: [{ name: 'Media', path: '/media' }] }, tools: {}, driveLetter: 'D' };
const args = { driveLetter: 'E', discName: 'Sample Movie', destinationType: 'local', localPath: 'C:\\Media', mode: 'movie' };
test('drive parsing retains both empty and loaded drives', () => {
  assert.deepEqual(parseDrives('[{"letter":"d:","label":"MOVIE","loaded":true,"model":"DVD"},{"letter":"E:","loaded":false}]'), [
    { letter: 'D', label: 'MOVIE', loaded: true, model: 'DVD' }, { letter: 'E', label: '', loaded: false, model: 'Optical drive' }
  ]);
});
test('explicit selected drive overrides preference and stays local', () => {
  const job = validateJob(args, config, 'win32');
  assert.equal(job.driveLetter, 'E'); assert.equal(job.destinationType, 'local'); assert.equal(job.destination, 'C:\\Media'); assert.equal(job.minLengthSeconds, 3600);
});
test('NAS destination and TV settings are routed correctly', () => {
  const job = validateJob({ ...args, destinationType: 'nas', nasIndex: 0, mode: 'tv', season: '3', minLength: '12' }, config, 'win32');
  assert.equal(job.destination, '/media'); assert.equal(job.season, 3); assert.equal(job.minLengthSeconds, 720); assert.equal(job.nas.host, 'nas'); assert.equal(job.nas.discFolders,true);
  const plex = validateJob({...args,destinationType:'nas',nasIndex:0,mode:'tv',season:'3',minLength:'12'},{...config,nas:{...config.nas,discFolders:false}},'win32');
  assert.equal(plex.nas.discFolders,false);
});
test('invalid filename, drive, path, destination and season are rejected', () => {
  for (const overrides of [{ discName: '../evil' }, { discName: 'CON' }, { driveLetter: '1' }, { localPath: 'relative' }, { destinationType: 'nas', nasIndex: 9 }, { mode: 'tv', season: -1, minLength: 1 }]) {
    assert.throws(() => validateJob({ ...args, ...overrides }, config, 'win32'));
  }
});
test('configuration migrates existing fields without changing source', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripdisc-test'));
  try {
    const orig = path.join(dir, 'legacy.json'), saved = path.join(dir, 'saved.json');
    fs.writeFileSync(orig, JSON.stringify(config));
    assert.deepEqual(readConfig(saved, orig).nas.paths, config.nas.paths);
    fs.writeFileSync(saved, JSON.stringify({ ...config, driveLetter: 'F' }));
    assert.equal(readConfig(saved, orig).driveLetter, 'F');
    assert.equal(JSON.parse(fs.readFileSync(orig)).driveLetter, 'D');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
