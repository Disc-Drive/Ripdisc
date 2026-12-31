'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

for (const [htmlFile, jsFile] of [['index.html', 'renderer.js'], ['settings.html', 'settings.js']]) {
  test(htmlFile + ' contains all statically referenced controls and local assets', () => {
    const html = read(htmlFile);
    const js = read(jsFile);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(ids.length, new Set(ids).size, 'duplicate HTML IDs');
    for (const match of js.matchAll(/\$\('([a-zA-Z][\w-]*)'\)/g)) {
      assert.ok(ids.includes(match[1]), 'Missing control: ' + match[1]);
    }
    for (const match of html.matchAll(/(?:href|src)="([^"]+\.(?:css|js))"/g)) {
      assert.ok(fs.existsSync(path.join(root, match[1])), 'Missing asset: ' + match[1]);
    }
    assert.ok(html.includes('Content-Security-Policy'));
  });
}
test('ripping script is included at exactly the same path expected by app', () => {
  const appPackage = JSON.parse(read('package.json'));
  const resource = appPackage.build.extraResources.find(r => r.to === 'ripdisc.ps1');
  assert.equal(resource.from, 'ripdisc.ps1');
  assert.ok(fs.existsSync(path.join(root, resource.from)));
  assert.match(read('main.js'), /process\.resourcesPath, 'ripdisc\.ps1'/);
});
