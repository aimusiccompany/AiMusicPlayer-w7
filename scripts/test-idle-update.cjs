const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const idleCheck = source.slice(source.indexOf('function hasQuietUpdateWindow'), source.indexOf('async function isBroadcastIdle'));
const watch = source.slice(source.indexOf('function startIdleInstallWatch'), source.indexOf('function sendToRenderer'));

async function test() {
  let sourceUrl = null;
  const audio = { getAttribute() { return sourceUrl; } };
  const state = { scheduleReady: true, activeRecord: null, playlist: [] };
  const context = vm.createContext({
    document: { readyState: 'complete', getElementById: () => audio },
    window: { playerState: state },
    Date: class extends Date { constructor() { super(2026, 11, 4, 22, 0); } }
  });
  vm.runInContext(idleCheck, context);
  assert.equal(context.hasQuietUpdateWindow(120000), true);
  state.scheduleReady = false;
  assert.equal(context.hasQuietUpdateWindow(120000), false);
  state.scheduleReady = true;
  state.activeRecord = { type: 'specialAd' };
  assert.equal(context.hasQuietUpdateWindow(120000), false);
  state.activeRecord = null;
  sourceUrl = 'song.mp3';
  assert.equal(context.hasQuietUpdateWindow(120000), false);
  sourceUrl = null;
  state.playlist = [{ startTimeMs: 22 * 3600000 + 60000 }];
  assert.equal(context.hasQuietUpdateWindow(120000), false);

  let callback, clock = 0, quiet = true, installs = 0;
  const timerContext = vm.createContext({
    idleInstallTimer: null, installInProgress: false,
    IDLE_UPDATE_CHECK_MS: 10000, IDLE_UPDATE_CONFIRM_MS: 30000,
    Date: { now: () => clock },
    setInterval(fn) { callback = fn; return 1; },
    clearInterval() {},
    isBroadcastIdle: async () => quiet,
    installDownloadedUpdate() { installs++; timerContext.installInProgress = true; }
  });
  vm.runInContext(watch, timerContext);
  timerContext.startIdleInstallWatch({});
  await new Promise(setImmediate);
  clock = 20000;
  quiet = false;
  await callback();
  clock = 30000;
  quiet = true;
  await callback();
  clock = 50000;
  await callback();
  assert.equal(installs, 0);
  clock = 60000;
  await callback();
  await callback();
  assert.equal(installs, 1);
  console.log('Idle update: scheduled audio, buffering, short gaps and once-only silent install passed');
}

test().catch((error) => { console.error(error); process.exitCode = 1; });
