
import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ensureWorkerStarted } from '../../src/services/worker-spawner.js';

const WORKER_SPAWNER_PATH = join(import.meta.dir, '../../src/services/worker-spawner.ts');
const workerSpawnerSource = readFileSync(WORKER_SPAWNER_PATH, 'utf-8');

describe('ensureWorkerStarted validation guards', () => {

  it('returns "dead" when workerScriptPath is empty string', async () => {
    const result = await ensureWorkerStarted(39001, '');
    expect(result).toBe('dead');
  });

  it('returns "dead" when workerScriptPath does not exist on disk', async () => {
    const bogusPath = '/tmp/__claude-mem-test-nonexistent-worker-script-' + Date.now() + '.cjs';
    const result = await ensureWorkerStarted(39002, bogusPath);
    expect(result).toBe('dead');
  });
});

describe('ensureWorkerStarted stale PID self-heal (#3224)', () => {
  it('clears the PID file and continues spawn when a live PID never becomes healthy', () => {
    expect(workerSpawnerSource).toContain('removePidFile()');
    expect(workerSpawnerSource).toContain(
      'PID file claims a live process but worker port never became healthy — clearing PID and continuing spawn'
    );
    // Regression: the old branch returned 'warming' and permanently blocked
    // lazy-spawn / self-heal when worker.pid was stale or PID-reused.
    expect(workerSpawnerSource).not.toContain(
      'Live PID detected but worker did not become healthy before timeout — likely still starting'
    );
  });
});
