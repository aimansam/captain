// Import this first in a test that imports src/docker.js: that module opens its data folder when it
// loads, and without DATA_DIR it would be the machine's own /data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-test-data-'));
process.env.DATA_DIR = dir;
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
