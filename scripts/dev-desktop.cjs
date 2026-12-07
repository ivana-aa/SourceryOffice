const { spawn } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const vite = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5198', '--strictPort'], { cwd: root, stdio: 'inherit', windowsHide: true });
let desktop;
let stopped = false;
const stop = () => { if (stopped) return; stopped = true; desktop?.kill(); vite.kill(); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
vite.on('exit', code => { if (!stopped) { desktop?.kill(); process.exitCode = code || 1; } });
(async () => {
  for (let tries = 0; tries < 100; tries++) {
    if (stopped || vite.exitCode !== null) return;
    try {
      const response = await fetch('http://127.0.0.1:5198/', { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        desktop = spawn(require('electron'), [root], { cwd: root, env: { ...env, OFFICELAB_DEV_URL: 'http://127.0.0.1:5198/' }, stdio: 'inherit', windowsHide: true });
        desktop.on('exit', code => { stop(); process.exitCode = code || 0; });
        return;
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  console.error('Vite did not become ready'); stop(); process.exitCode = 1;
})();
