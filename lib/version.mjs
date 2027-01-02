import { readFileSync } from 'node:fs';

// The desktop updater puts the host package manifest beside the active server.
export const moraiVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
