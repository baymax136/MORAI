import { spawn } from 'node:child_process';

// Windows taskkill /T follows parent PIDs even for a detached process. Exit
// this short-lived parent once MORAI has verified the new KAP instance.
const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { detached: true, windowsHide: true, stdio: 'ignore' });
let ready = false;
child.once('error', () => process.exit(1));
child.once('exit', () => process.exit(1));
process.once('message', message => {
  if (message !== 'ready') return;
  ready = true;
  child.unref();
  process.disconnect();
});
process.once('disconnect', () => {
  if (!ready) child.kill();
});
child.once('spawn', () => process.send(child.pid));
