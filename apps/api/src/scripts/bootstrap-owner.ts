import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';
import { createDb, eq, isNull, and, stores, users } from '@codro/db';
import { passwordSchema, usernameSchema } from '@codro/shared';
import dotenv from 'dotenv';
import { z } from 'zod';
import { writeAuditLog } from '../lib/audit.ts';
import { hashPassword } from '../lib/password.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const bootstrapSchema = z
  .object({
    storeNameAr: z.string().trim().min(2).max(120),
    storeNameEn: z.string().trim().max(120).optional(),
    username: usernameSchema,
    fullName: z.string().trim().min(2).max(120),
    password: passwordSchema,
  })
  .strict();

async function promptLine(label: string): Promise<string> {
  if (!input.isTTY) {
    throw new Error(`Missing required input in non-interactive mode: ${label}`);
  }
  const rl = createInterface({ input, output });
  try {
    return await rl.question(`${label}: `);
  } finally {
    rl.close();
  }
}

async function promptSecret(label: string): Promise<string> {
  if (!input.isTTY) {
    throw new Error(
      `Missing required secret in non-interactive mode: ${label}`,
    );
  }

  return new Promise((resolve, reject) => {
    output.write(`${label}: `);
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');

    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          input.setRawMode(Boolean(wasRaw));
          input.pause();
          input.removeListener('data', onData);
          output.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          input.setRawMode(Boolean(wasRaw));
          input.pause();
          input.removeListener('data', onData);
          output.write('\n');
          reject(new Error('Aborted'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        value += ch;
      }
    };

    input.on('data', onData);
  });
}

async function main(): Promise<void> {
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) {
    console.error('DATABASE_URL environment variable is required.');
    process.exit(1);
  }

  const storeNameAr =
    process.env['BOOTSTRAP_STORE_NAME_AR'] ??
    (await promptLine('Store name (Arabic)'));
  const storeNameEnRaw =
    process.env['BOOTSTRAP_STORE_NAME_EN'] ??
    (input.isTTY ? await promptLine('Store name (English, optional)') : '');
  const username =
    process.env['BOOTSTRAP_OWNER_USERNAME'] ??
    (await promptLine('Owner username (lowercase, 3-50 chars)'));
  const fullName =
    process.env['BOOTSTRAP_OWNER_FULL_NAME'] ??
    (await promptLine('Owner full name'));
  const password =
    process.env['BOOTSTRAP_OWNER_PASSWORD'] ??
    (await promptSecret('Owner password (min 8 chars)'));

  const parsed = bootstrapSchema.parse({
    storeNameAr,
    storeNameEn:
      storeNameEnRaw.trim().length > 0 ? storeNameEnRaw.trim() : undefined,
    username,
    fullName,
    password,
  });

  const conn = createDb(databaseUrl);
  try {
    const existingOwners = await conn.db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(
        and(
          eq(users.role, 'owner'),
          eq(users.isActive, true),
          isNull(users.deletedAt),
        ),
      )
      .limit(1);

    if (existingOwners.length > 0) {
      console.error(
        `Bootstrap aborted: an active owner (${existingOwners[0]?.username}) already exists.`,
      );
      process.exit(1);
    }

    const passwordHash = await hashPassword(parsed.password);

    const created = await conn.db.transaction(async (tx) => {
      const [store] = await tx
        .insert(stores)
        .values({
          nameAr: parsed.storeNameAr,
          nameEn: parsed.storeNameEn ?? null,
        })
        .returning();
      if (!store) throw new Error('Failed to create store');

      const [owner] = await tx
        .insert(users)
        .values({
          storeId: store.id,
          username: parsed.username,
          fullName: parsed.fullName,
          role: 'owner',
          passwordHash,
          isActive: true,
        })
        .returning();
      if (!owner) throw new Error('Failed to create owner user');

      await writeAuditLog(tx, {
        storeId: store.id,
        actorId: owner.id,
        action: 'bootstrap.owner_created',
        entityType: 'user',
        entityId: owner.id,
        metadata: { username: owner.username },
        ipAddress: 'cli',
      });

      return { store, owner };
    });

    console.log(
      `Bootstrapped store "${created.store.nameAr}" (${created.store.id}) with owner "${created.owner.username}" (${created.owner.id}).`,
    );
  } finally {
    await conn.close();
  }
}

main().catch((err) => {
  console.error('Bootstrap failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
