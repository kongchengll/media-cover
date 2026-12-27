// 只响应管理员确认的下载。安装、服务启动、定时任务都不触发该操作。
const {spawn} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const config = require('./config');

let state = 'idle';
function status() { return {state}; }
function start() {
  if (state === 'downloading') return status();
  const cli = path.join(path.dirname(require.resolve('playwright/package.json')), 'cli.js');
  const dir = config.dataDir();
  fs.mkdirSync(dir, {recursive:true});
  const fd = fs.openSync(path.join(dir, 'browser-install.log'), 'w', 0o600);
  let child;
  try {
    child = spawn(process.execPath, [cli, 'install', 'chromium', '--only-shell', '--no-remove', '--no-progress'], {
      stdio: ['ignore',fd,fd], windowsHide:true, detached:process.platform==='linux',
      env: {...process.env, PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT:'15000'},
    });
  } finally { fs.closeSync(fd); }
  state = 'downloading';
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    // Linux 下连同 Playwright 派生的下载进程一并停止。
    if (process.platform==='linux' && child.pid) {
      try {process.kill(-child.pid, 'SIGKILL');} catch {child.kill('SIGKILL');}
    } else child.kill('SIGKILL');
  }, 120000);
  child.once('error', err => console.error('[Chromium]', err.message));
  child.once('close', code => {
    clearTimeout(timer);
    state = timedOut ? 'timeout' : code===0 ? 'ready' : 'failed';
  });
  return status();
}
module.exports = {start, status};
