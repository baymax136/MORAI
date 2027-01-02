// Optional entry point for the portable desktop preview. Use a distinct profile
// so it cannot replace an installed app's settings, update slot or live service.
import { app } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = app.commandLine.getSwitchValue('user-data-dir') || join(app.getPath('appData'), 'MORAI-Client-Preview');
mkdirSync(root, { recursive: true });
app.setPath('userData', root);
app.setPath('sessionData', root);
if (!app.commandLine.hasSwitch('user-data-dir')) app.commandLine.appendSwitch('user-data-dir', root);
app[Symbol.for('morai.clientPreview')] = true;
process.env.MORAI_DATA_DIR = join(root, 'data');
process.env.MORAI_LOCAL_ONLY = '1';
process.env.MORAI_PORT = '18787';
// The preview always loads its bundled UI, independent of production update slots.
await import('./main.mjs');
