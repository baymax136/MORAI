import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { pageAssets } from './page-assets.mjs';

const path = name => fileURLToPath(new URL(name, import.meta.url));
execFileSync(process.execPath, [path('../relay-server/build-static.mjs'), '--android'], { stdio: 'inherit' });
for (const [name, data] of pageAssets(path('..'), path('www'))) writeFileSync(path('www/' + name), data);
const icons = 'android/app/src/main/res/drawable-nodpi';
mkdirSync(path(icons), { recursive: true });
copyFileSync(path('../public/morai-icon-192.png'), path(`${icons}/morai_android_icon.png`));
