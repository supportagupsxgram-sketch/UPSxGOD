import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upsxgod-test-'));
process.env.UPSX_DATA_DIR = testDataDir;
process.env.PORT = '0';

const { startServer, server } = await import('./server.js');

function serverUrl() {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server is not listening');
  return `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  await new Promise((resolve) => {
    if (server.listening) return resolve();
    server.once('listening', resolve);
    startServer();
  });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(() => resolve()));
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('UPSxGOD Node.js API', () => {
  it('returns a healthy service status', async () => {
    const response = await fetch(`${serverUrl()}/api/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, service: 'UPSxGOD' });
  });

  it('adds a manual Instagram group and persists it in the API state', async () => {
    const response = await fetch(`${serverUrl()}/api/groups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'manual', thread_id: 'https://www.instagram.com/direct/t/987654321/', name: 'QA Group' }),
    });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.success).toBe(true);
    expect(payload.groups.some((group) => group.id === '987654321' && group.name === 'QA Group')).toBe(true);
  });
});
