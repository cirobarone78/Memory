import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'fs';
import { spawnSync } from 'child_process';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  readInstallMarker,
  writeInstallMarker,
  isInstallCurrent,
  platformBunRemediation,
  platformUvRemediation,
  ensureTreeSitterCliBinary,
  installPluginDependencies,
} from '../src/npx-cli/install/setup-runtime';
import { warnMarketplaceTreeSitterCliIfUnavailable } from '../src/npx-cli/commands/install';
import type { InstallSummary } from '../src/npx-cli/install/error-reporter';

const SETUP_RUNTIME_SOURCE_PATH = join(import.meta.dir, '..', 'src', 'npx-cli', 'install', 'setup-runtime.ts');
const SHARED_SPAWN_SOURCE_PATH = join(import.meta.dir, '..', 'src', 'shared', 'spawn.ts');
const DOCTOR_SOURCE_PATH = join(import.meta.dir, '..', 'src', 'npx-cli', 'commands', 'doctor.ts');

function probeBunVersion(): string | null {
  try {
    const result = spawnSync('bun', ['--version'], {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return result.status === 0 ? result.stdout.trim() : null;
  } catch {
    return null;
  }
}

describe('setup-runtime install marker', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(
      tmpdir(),
      `setup-runtime-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe('readInstallMarker', () => {
    it('returns null when marker file is missing', () => {
      expect(readInstallMarker(tempDir)).toBeNull();
    });

    it('returns null when marker file is invalid JSON', () => {
      writeFileSync(join(tempDir, '.install-version'), 'not valid json');
      expect(readInstallMarker(tempDir)).toBeNull();
    });

    it('returns parsed marker when file is valid', () => {
      writeInstallMarker(tempDir, '1.2.3', '1.0.0', '0.5.0');
      const marker = readInstallMarker(tempDir);
      expect(marker).not.toBeNull();
      expect(marker?.version).toBe('1.2.3');
      expect(marker?.bun).toBe('1.0.0');
      expect(marker?.uv).toBe('0.5.0');
    });

    it('returns parsed marker when file is a legacy plain-text version', () => {
      writeFileSync(join(tempDir, '.install-version'), '12.4.4\n');
      const marker = readInstallMarker(tempDir);
      expect(marker).toEqual({ version: '12.4.4' });
    });

    it('normalizes a leading v in legacy plain-text versions', () => {
      writeFileSync(join(tempDir, '.install-version'), 'v12.4.4\n');
      const marker = readInstallMarker(tempDir);
      expect(marker).toEqual({ version: '12.4.4' });
    });
  });

  describe('writeInstallMarker', () => {
    it('writes a JSON file with the canonical schema { version, bun, uv, installedAt }', () => {
      writeInstallMarker(tempDir, '12.4.7', '1.2.0', '0.4.18');

      const path = join(tempDir, '.install-version');
      expect(existsSync(path)).toBe(true);

      const parsed = JSON.parse(readFileSync(path, 'utf-8'));
      expect(parsed.version).toBe('12.4.7');
      expect(parsed.bun).toBe('1.2.0');
      expect(parsed.uv).toBe('0.4.18');
      expect(typeof parsed.installedAt).toBe('string');
      expect(() => new Date(parsed.installedAt).toISOString()).not.toThrow();
    });

    it('only writes the four documented fields', () => {
      writeInstallMarker(tempDir, '1.0.0', '1.0.0', '0.1.0');
      const parsed = JSON.parse(readFileSync(join(tempDir, '.install-version'), 'utf-8'));
      expect(Object.keys(parsed).sort()).toEqual(['bun', 'installedAt', 'uv', 'version'].sort());
    });
  });

  describe('isInstallCurrent', () => {
    it('returns false when node_modules is missing', () => {
      writeInstallMarker(tempDir, '1.0.0', '1.0.0', '0.1.0');
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(false);
    });

    it('returns false when marker is missing (but node_modules exists)', () => {
      mkdirSync(join(tempDir, 'node_modules'));
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(false);
    });

    it('returns false when marker version does not match expected', () => {
      mkdirSync(join(tempDir, 'node_modules'));
      const bunVersion = probeBunVersion() ?? '1.0.0';
      writeInstallMarker(tempDir, '1.0.0', bunVersion, '0.1.0');
      expect(isInstallCurrent(tempDir, '2.0.0')).toBe(false);
    });

    it('returns true when marker matches version and bun version matches', () => {
      const bunVersion = probeBunVersion();
      if (!bunVersion) {
        return;
      }
      mkdirSync(join(tempDir, 'node_modules'));
      writeInstallMarker(tempDir, '1.0.0', bunVersion, '0.1.0');
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(true);
    });

    it('returns false for a matching legacy plain-text marker when bun is available', () => {
      const bunVersion = probeBunVersion();
      if (!bunVersion) {
        return;
      }
      mkdirSync(join(tempDir, 'node_modules'));
      writeFileSync(join(tempDir, '.install-version'), '1.0.0\n');
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(false);
    });
  });

  describe('platform remediation strings (Phase 5)', () => {
    it('bun remediation is non-empty and references Bun install', () => {
      const text = platformBunRemediation();
      expect(text.length).toBeGreaterThan(0);
      expect(text).toContain('Bun');
      expect(text).toContain('claude-mem install');
    });

    it('uv remediation is non-empty and references uv install', () => {
      const text = platformUvRemediation();
      expect(text.length).toBeGreaterThan(0);
      expect(text.toLowerCase()).toContain('uv');
      expect(text).toContain('claude-mem install');
    });
  });
});

describe('setup-runtime Windows spawn hygiene', () => {
  it('does not use shell: IS_WINDOWS for bun/uv version probes', () => {
    const source = readFileSync(SETUP_RUNTIME_SOURCE_PATH, 'utf-8');
    const sharedSpawnSource = readFileSync(SHARED_SPAWN_SOURCE_PATH, 'utf-8');
    expect(source).not.toContain('shell: IS_WINDOWS');
    expect(source).toContain('buildSpawnSyncInvocation(command, args, options)');
    expect(source).toContain('lookupWindowsCommand(command)');
    expect(sharedSpawnSource).toContain("spawnSync('where', [command]");
    expect(sharedSpawnSource).toContain('windowsHide: true');
  });
});

describe('tree-sitter-cli provisioning', () => {
  let tempDir: string;

  function summaryWithWarnings(): InstallSummary {
    return { warnings: [] } as unknown as InstallSummary;
  }

  beforeEach(() => {
    tempDir = join(tmpdir(), `tree-sitter-cli-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(tempDir, 'node_modules', 'tree-sitter-cli'), { recursive: true });
    writeFileSync(join(tempDir, 'node_modules', 'tree-sitter-cli', 'package.json'), '{}');
  });

  afterEach(() => rmSync(tempDir, { recursive: true, force: true }));

  it('provisions an absent binary by running the package install script', () => {
    const pkgDir = join(tempDir, 'node_modules', 'tree-sitter-cli');
    writeFileSync(join(pkgDir, 'install.js'), "require('fs').writeFileSync('tree-sitter', '')");
    expect(ensureTreeSitterCliBinary(tempDir).status).toBe('provisioned');
    expect(existsSync(join(pkgDir, 'tree-sitter'))).toBe(true);
  });

  it('skips provisioning when the binary is already present', () => {
    const pkgDir = join(tempDir, 'node_modules', 'tree-sitter-cli');
    writeFileSync(join(pkgDir, 'tree-sitter'), '');
    expect(ensureTreeSitterCliBinary(tempDir)).toEqual({ status: 'present' });
  });

  it('does not escape targetDir when an ancestor node_modules has tree-sitter-cli', () => {
    const ancestorRoot = join(tempDir, 'ancestor');
    const targetDir = join(ancestorRoot, 'child', 'target');
    const ancestorPkgDir = join(ancestorRoot, 'node_modules', 'tree-sitter-cli');
    mkdirSync(join(targetDir, 'node_modules'), { recursive: true });
    mkdirSync(ancestorPkgDir, { recursive: true });
    writeFileSync(join(ancestorPkgDir, 'package.json'), '{}');
    writeFileSync(join(ancestorPkgDir, 'tree-sitter'), '');
    const result = ensureTreeSitterCliBinary(targetDir);
    expect(result.status).toBe('unavailable');
    expect(result.detail).toContain(join(targetDir, 'node_modules', 'tree-sitter-cli'));
  });

  it('returns unavailable for a malformed package path without throwing', () => {
    const target = join(tempDir, 'node_modules');
    rmSync(join(target, 'tree-sitter-cli'), { recursive: true, force: true });
    writeFileSync(join(target, 'tree-sitter-cli'), 'not a directory');
    const result = ensureTreeSitterCliBinary(tempDir);
    expect(() => ensureTreeSitterCliBinary(tempDir)).not.toThrow();
    expect(result.status).toBe('unavailable');
    expect(result.detail).toContain('not a directory');
  });

  it('returns unavailable when the package install script is missing', () => {
    mkdirSync(join(tempDir, 'node_modules', 'tree-sitter-cli', 'tree-sitter'));
    const result = ensureTreeSitterCliBinary(tempDir);
    expect(result.status).toBe('unavailable');
    expect(result.detail).toContain('install script not found');
  });

  it('returns unavailable when install exits 0 without producing a binary', () => {
    const pkgDir = join(tempDir, 'node_modules', 'tree-sitter-cli');
    writeFileSync(join(pkgDir, 'install.js'), 'process.exit(0)');
    const result = ensureTreeSitterCliBinary(tempDir);
    expect(result.status).toBe('unavailable');
    expect(result.detail).toContain('without producing a binary');
  });

  it('returns unavailable when install exits non-zero', () => {
    const pkgDir = join(tempDir, 'node_modules', 'tree-sitter-cli');
    writeFileSync(join(pkgDir, 'install.js'), 'process.exit(2)');
    const result = ensureTreeSitterCliBinary(tempDir);
    expect(result.status).toBe('unavailable');
    expect(result.detail).toContain('exited with 2');
  });

  it('returns unavailable when install times out', () => {
    const pkgDir = join(tempDir, 'node_modules', 'tree-sitter-cli');
    writeFileSync(join(pkgDir, 'install.js'), 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)');
    const previous = process.env.CLAUDE_MEM_INSTALL_TIMEOUT_MS;
    process.env.CLAUDE_MEM_INSTALL_TIMEOUT_MS = '10';
    try {
      const result = ensureTreeSitterCliBinary(tempDir);
      expect(result.status).toBe('unavailable');
      expect(result.detail).toContain('timed out after 10ms');
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_INSTALL_TIMEOUT_MS;
      else process.env.CLAUDE_MEM_INSTALL_TIMEOUT_MS = previous;
    }
  });

  it('installPluginDependencies resolves when the local tree-sitter-cli package lacks install.js and a binary', async () => {
    const bunPath = join(tempDir, process.platform === 'win32' ? 'fake-bun.cmd' : 'fake-bun');
    writeFileSync(join(tempDir, 'package.json'), JSON.stringify({ dependencies: { 'tree-sitter-cli': '1.0.0' } }));
    if (process.platform === 'win32') {
      writeFileSync(bunPath, '@echo off\r\nexit /b 0\r\n');
    } else {
      writeFileSync(bunPath, '#!/bin/sh\nexit 0\n');
      chmodSync(bunPath, 0o755);
    }
    await expect(installPluginDependencies(tempDir, bunPath)).resolves.toBeUndefined();
  });

  it('adds an actionable marketplace warning when provisioning is unavailable', () => {
    const summary = summaryWithWarnings();
    warnMarketplaceTreeSitterCliIfUnavailable(summary, tempDir);
    expect(summary.warnings).toEqual([
      expect.objectContaining({
        component: 'marketplace-tree-sitter-cli',
        remediation: 'Smart-explore may use a PATH tree-sitter binary if available.',
      }),
    ]);
  });

  it('does not add a marketplace warning when the binary is already present', () => {
    const pkgDir = join(tempDir, 'node_modules', 'tree-sitter-cli');
    const summary = summaryWithWarnings();
    writeFileSync(join(pkgDir, 'tree-sitter'), '');
    warnMarketplaceTreeSitterCliIfUnavailable(summary, tempDir);
    expect(summary.warnings).toEqual([]);
  });

  it('retains ignore-scripts and wires the marketplace warning helper into both success paths', () => {
    const source = readFileSync(SETUP_RUNTIME_SOURCE_PATH, 'utf-8');
    const installSource = readFileSync(join(import.meta.dir, '..', 'src', 'npx-cli', 'commands', 'install.ts'), 'utf-8');
    expect(source).toContain('--frozen-lockfile --ignore-scripts');
    expect(installSource).toContain("['install', '--omit=dev', '--ignore-scripts']");
    expect(source).toContain('ensureTreeSitterCliBinary(targetDir)');
    expect(installSource.match(/warnMarketplaceTreeSitterCliIfUnavailable\(summary, marketplaceDir\)/g)).toHaveLength(2);
  });
});

describe('doctor marketplace runtime hygiene', () => {
  it('checks the executable marketplace root marker, not only node_modules', () => {
    const source = readFileSync(DOCTOR_SOURCE_PATH, 'utf-8');
    expect(source).toContain("name: 'Marketplace runtime'");
    expect(source).toContain('isInstallCurrent(marketplaceDir, readPluginVersion())');
    expect(source).toContain('install marker missing');
    expect(source).toContain('install marker stale');
  });
});
