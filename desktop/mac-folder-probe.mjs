import { opendir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function readFolderStatus(path, open = opendir) {
  try {
    // A stat/access check alone does not exercise Files and Folders consent.
    const dir = await open(path, { bufferSize: 1 });
    try { await dir.read(); } finally { await dir.close(); }
    return 'available';
  } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) return 'denied';
    return error.code === 'ENOENT' ? 'missing' : 'unavailable';
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(await readFolderStatus(process.argv[2]));
}
