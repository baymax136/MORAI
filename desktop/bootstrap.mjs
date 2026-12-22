import { app } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createUpdateSlots } from './update-slots.mjs';

app.setName('MORAI');
if (!app.requestSingleInstanceLock()) app.quit();
else {
  const base = app.getAppPath();
  const dir = join(app.getPath('userData'), 'desktop-updates');
  let root = base;
  let slots;
  try {
    slots = createUpdateSlots({ base, dir });
    root = slots.boot().root;
    app.once('quit', slots.cleanup);
    process.once('exit', slots.cleanup);
  } catch (error) {
    console.error('内部更新状态不可用，继续使用安装版。', error.message);
    slots = undefined;
  }
  // The installed verifier stays in charge when the current desktop code
  // itself comes from an update. No renderer can obtain this object.
  app[Symbol.for('morai.updateSlots')] = slots;
  try { await import(pathToFileURL(join(root, 'desktop', 'main.mjs')).href); }
  catch (error) {
    if (root === base) throw error;
    slots.fail('新版桌面启动失败，已返回安装版。');
    console.error(error.message);
    await import('./main.mjs');
  }
}
