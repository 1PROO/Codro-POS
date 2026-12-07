import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@codro/db';
import { serve } from '@hono/node-server';
import dotenv from 'dotenv';
import { createApp } from './app.ts';
import { parseEnv } from './config/env.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

let env;
try {
  env = parseEnv(process.env);
} catch (err) {
  console.error('Invalid environment configuration:', err);
  process.exit(1);
}

const conn = createDb(env.DATABASE_URL);
const { app } = createApp({ db: conn.db, env });

const server = serve(
  {
    fetch: app.fetch,
    hostname: env.API_HOST,
    port: env.API_PORT,
  },
  (info) => {
    console.log(
      `Codro POS API listening on http://${info.address}:${info.port} (${env.NODE_ENV})`,
    );
  },
);

const shutdown = async () => {
  server.close();
  await conn.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
