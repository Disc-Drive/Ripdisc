'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

for (const [htmlFile, jsFile] of [['index.html', 'renderer.js'], ['settings.html', 'settings.js'], ['update.html', 'update.js']]) {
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

test('the desktop executable runs the native Node ripping backend without a PowerShell script', () => {
  const appPackage = JSON.parse(read('package.json'));
  assert.ok(appPackage.build.win.target.includes('portable'));
  assert.ok(appPackage.build.win.target.includes('nsis'));
  assert.ok(appPackage.build.linux.target.includes('AppImage'));
  assert.ok(appPackage.build.linux.target.includes('deb'));
  assert.match(read('main.js'), /require\('\s*\.\/lib\/ripper'\)/);
  assert.ok(!read('main.js').includes('ripdisc.ps1'));
});
