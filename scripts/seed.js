// Seed script: creates one project per region with 3 sessions each
// Run: node scripts/seed.js

import fs from 'fs';
import os from 'os';
import path from 'path';
import { REGIONS, capitalize } from '../shared/constants.js';

const BASE = 'http://127.0.0.1:3456';

function loadToken() {
  try {
    return fs.readFileSync(path.join(os.homedir(), '.cc-gui', 'auth-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

async function seed() {
  const token = loadToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  for (const region of REGIONS) {
    console.log(`Creating ${region.name} project...`);
    const res = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: region.name, path: process.env.HOME || '/tmp' }),
    });
    const project = await res.json();

    for (const starter of region.starters) {
      const title = capitalize(starter);
      console.log(`  Adding ${title}...`);
      await fetch(`${BASE}/api/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId: project.id, name: title, command: 'codex' }),
      });
    }
  }
  console.log('\nDone! All 8 regions with 24 Codex Pokemon created.');
  console.log('Open http://localhost:5173 to see them.');
}

seed().catch(console.error);
