import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const WORKSPACE_MARKER = 'pnpm-workspace.yaml';

export interface LoadRootEnvOptions {
  startDir?: string | undefined;
  targetEnv?: NodeJS.ProcessEnv | undefined;
}

export interface LoadRootEnvResult {
  repoRoot: string;
  envPath: string;
  exists: boolean;
}

/**
 * Walks upward from `startDir` until `pnpm-workspace.yaml` is found.
 */
export function findRepoRoot(
  startDir = path.dirname(fileURLToPath(import.meta.url)),
): string {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, WORKSPACE_MARKER))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(
        `Could not locate repository root (${WORKSPACE_MARKER} not found starting from ${startDir}).`,
      );
    }
    current = parent;
  }
}

/**
 * Loads `<repoRoot>/.env` into `targetEnv` (default `process.env`) when present,
 * without overwriting already-set environment variables.
 */
export function loadRootEnv(
  options: LoadRootEnvOptions = {},
): LoadRootEnvResult {
  const repoRoot = findRepoRoot(options.startDir);
  const envPath = path.join(repoRoot, '.env');
  const exists = fs.existsSync(envPath);
  if (exists) {
    const targetEnv = options.targetEnv ?? process.env;
    dotenv.config({ path: envPath, processEnv: targetEnv, quiet: true });
  }
  return { repoRoot, envPath, exists };
}

/**
 * Ensures root `.env` is loaded and returns `DATABASE_URL`, throwing a clear
 * error pointing to the exact expected `.env` path if missing.
 */
export function requireDatabaseUrl(options: LoadRootEnvOptions = {}): string {
  const targetEnv = options.targetEnv ?? process.env;
  const { envPath, exists } = loadRootEnv({
    startDir: options.startDir,
    targetEnv,
  });

  const databaseUrl = targetEnv['DATABASE_URL']?.trim();
  if (!databaseUrl) {
    if (!exists) {
      throw new Error(
        `DATABASE_URL is required, and root .env file was not found at ${envPath}. Copy .env.example to ${envPath} or set DATABASE_URL in the environment.`,
      );
    }
    throw new Error(
      `DATABASE_URL is not defined or is empty in ${envPath}. Set DATABASE_URL in ${envPath} or in the environment.`,
    );
  }
  return databaseUrl;
}
