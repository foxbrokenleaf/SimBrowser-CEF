'use strict';

/*
 * Launcher used by `npm start`. Some environments (including the harness that
 * generated this project) export ELECTRON_RUN_AS_NODE=1, which makes the
 * Electron binary run as plain Node. The browser window needs the GUI runtime,
 * so launch with that variable removed.
 */
const { spawn } = require('node:child_process');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');
const electronPath = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

const child = spawn(electronPath, ['.'], {
  cwd: projectRoot,
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('error', (error) => {
  console.error('[SimBrowser] 无法启动 Electron：', error);
  process.exitCode = 1;
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[SimBrowser] Electron 被信号终止：${signal}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = code ?? 0;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!child.killed) child.kill();
  });
}
