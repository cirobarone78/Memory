import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  compareCacheVersionNamesDesc,
  listCacheWorkerScriptCandidates,
  parseCacheVersionKey,
} from '../../src/shared/worker-utils.js';

describe('cache version semver resolve (#3298)', () => {
  it('parseCacheVersionKey reads major.minor.patch from a directory name', () => {
    expect(parseCacheVersionKey('13.11.0')).toEqual([13, 11, 0]);
    expect(parseCacheVersionKey('13.10.4')).toEqual([13, 10, 4]);
    expect(parseCacheVersionKey(join('/tmp', 'cache', '13.11.0'))).toEqual([13, 11, 0]);
    expect(parseCacheVersionKey('not-a-version')).toEqual([0, 0, 0]);
  });

  it('compareCacheVersionNamesDesc ranks higher semver first', () => {
    expect(compareCacheVersionNamesDesc('13.11.0', '13.10.4')).toBeLessThan(0);
    expect(compareCacheVersionNamesDesc('13.10.4', '13.11.0')).toBeGreaterThan(0);
    expect(compareCacheVersionNamesDesc('13.11.0', '13.11.0')).toBe(0);
  });

  describe('listCacheWorkerScriptCandidates', () => {
    let cacheRoot: string;

    beforeEach(() => {
      cacheRoot = mkdtempSync(join(tmpdir(), 'cm-semver-cache-'));
    });

    afterEach(() => {
      rmSync(cacheRoot, { recursive: true, force: true });
    });

    function seedVersion(version: string, mtimeSec: number): string {
      const dir = join(cacheRoot, version);
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      writeFileSync(join(dir, 'scripts', 'worker-service.cjs'), '// stub\n');
      // utimesSync takes (atime, mtime) in seconds.
      utimesSync(dir, mtimeSec, mtimeSec);
      return dir;
    }

    it('prefers the highest semver even when an older dir has newer mtime', () => {
      // Reproduce #3298: 13.10.4 written ~after 13.11.0 during the same install.
      seedVersion('13.11.0', 1_000_000);
      seedVersion('13.10.4', 1_000_048);

      const candidates = listCacheWorkerScriptCandidates(cacheRoot);
      expect(candidates.length).toBe(2);
      expect(candidates[0]).toBe(join(cacheRoot, '13.11.0', 'scripts', 'worker-service.cjs'));
      expect(candidates[1]).toBe(join(cacheRoot, '13.10.4', 'scripts', 'worker-service.cjs'));
    });

    it('returns an empty list when the cache root is missing', () => {
      expect(listCacheWorkerScriptCandidates(join(cacheRoot, 'does-not-exist'))).toEqual([]);
    });
  });
});
