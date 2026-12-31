'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function viewContext() {
  const elements = new Map();
  const context = vm.createContext({
    console: {error() {}},
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id,{textContent:'',classList:{add(){}}});
        return elements.get(id);
      }
    }
  });
  Object.defineProperty(context,'api',{value:Object.freeze({}),writable:false,configurable:false,enumerable:true});
  context.window = context;
  return {context,elements};
}
for (const file of ['renderer.js','settings.js']) test(file + ' initializes with a non-configurable preload global', () => {
  const {context,elements} = viewContext();
  const source = fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  // An unavailable IPC bridge produces an explicit failure, not a script-load crash.
  assert.doesNotThrow(()=>vm.runInContext(source,context,{filename:file}));
  const notice = elements.get(file === 'renderer.js' ? 'formNotice' : 'settingsNotice');
  assert.match(notice.textContent,/connection failed/i);
});
test('preload subscriptions never return the Electron event emitter or event object', () => {
  const exposed = {};
  const handlers = {};
  const emitter = {
    invoke:()=>Promise.resolve(null),
    on(channel,callback){handlers[channel]=callback;return emitter;}
  };
  const source=fs.readFileSync(path.join(__dirname,'..','preload.js'),'utf8');
  vm.runInNewContext(source,{require:()=>({contextBridge:{exposeInMainWorld(name,value){exposed[name]=value;}},ipcRenderer:emitter})});
  const api=exposed.api;
  let received;
  assert.equal(api.onLog(value=>{received=value;}),undefined);
  handlers.log({sender:emitter},'hello');
  assert.equal(received,'hello');
  assert.equal(api.onJobStatus(()=>{}),undefined);
  assert.equal(api.onConfigUpdate(()=>{}),undefined);
  assert.equal(api.onActivityToggle(()=>{}),undefined);
});
