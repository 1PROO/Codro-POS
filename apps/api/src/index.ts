import { createDb, loadRootEnv } from '@codro/db';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { parseEnv } from './config/env.ts';

const { envPath, exists } = loadRootEnv();

let env;
try {
  env = parseEnv(process.env);
} catch (err) {
  if (!exists && !process.env['DATABASE_URL']) {
    console.error(
      `Root .env file not found at ${envPath}. Copy .env.example to ${envPath} or set required environment variables.`,
    );
  }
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
