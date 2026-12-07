import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findRepoRoot, loadRootEnv, requireDatabaseUrl } from './env-loader.ts';

describe('root .env loader', () => {
  const tempDirs: string[] = [];

  function makeTempRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codro-env-test-'));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
      'utf8',
    );
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves the repository root containing pnpm-workspace.yaml from nested script dirs', () => {
    const expectedRoot = findRepoRoot();
    expect(fs.existsSync(path.join(expectedRoot, 'pnpm-workspace.yaml'))).toBe(
      true,
    );

    const apiScriptsDir = path.join(
      expectedRoot,
      'apps',
      'api',
      'src',
      'scripts',
    );
    const apiSrcDir = path.join(expectedRoot, 'apps', 'api', 'src');
    const dbSrcDir = path.join(expectedRoot, 'packages', 'db', 'src');

    expect(findRepoRoot(apiScriptsDir)).toBe(expectedRoot);
    expect(findRepoRoot(apiSrcDir)).toBe(expectedRoot);
    expect(findRepoRoot(dbSrcDir)).toBe(expectedRoot);
  });

  it('loads DATABASE_URL from the root .env when invoked from apps/api/src/scripts without apps/.env', () => {
    const repoRoot = makeTempRepo();
    const nestedDir = path.join(repoRoot, 'apps', 'api', 'src', 'scripts');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, '.env'),
      'DATABASE_URL=postgres://pos:pos@localhost:5432/pos_dev\n',
      'utf8',
    );

    const targetEnv: NodeJS.ProcessEnv = {};
    const result = loadRootEnv({ startDir: nestedDir, targetEnv });
    expect(result.repoRoot).toBe(repoRoot);
    expect(result.envPath).toBe(path.join(repoRoot, '.env'));
    expect(result.exists).toBe(true);
    expect(requireDatabaseUrl({ startDir: nestedDir, targetEnv })).toBe(
      'postgres://pos:pos@localhost:5432/pos_dev',
    );
  });

  it('throws a clear error naming the root .env path when .env is missing and DATABASE_URL is unset', () => {
    const repoRoot = makeTempRepo();
    const nestedDir = path.join(repoRoot, 'apps', 'api', 'src', 'scripts');
    fs.mkdirSync(nestedDir, { recursive: true });

    const expectedEnvPath = path.join(repoRoot, '.env');
    const targetEnv: NodeJS.ProcessEnv = {};

    expect(() =>
      requireDatabaseUrl({ startDir: nestedDir, targetEnv }),
    ).toThrow(expectedEnvPath);
    expect(() =>
      requireDatabaseUrl({ startDir: nestedDir, targetEnv }),
    ).toThrow(/Copy \.env\.example/);
  });

  it('throws a clear error when .env exists without DATABASE_URL', () => {
    const repoRoot = makeTempRepo();
    fs.writeFileSync(
      path.join(repoRoot, '.env'),
      'NODE_ENV=development\n',
      'utf8',
    );

    const targetEnv: NodeJS.ProcessEnv = {};
    expect(() => requireDatabaseUrl({ startDir: repoRoot, targetEnv })).toThrow(
      path.join(repoRoot, '.env'),
    );
  });

  it('succeeds when DATABASE_URL is already set in the environment even without .env', () => {
    const repoRoot = makeTempRepo();
    const targetEnv: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://pos:pos@localhost:5432/pos_test',
    };

    expect(requireDatabaseUrl({ startDir: repoRoot, targetEnv })).toBe(
      'postgres://pos:pos@localhost:5432/pos_test',
    );
  });
});
