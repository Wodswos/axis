import type { BrowserContext } from '@playwright/test';
import { basename, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { DB } from '../apps/server/src/db';
import { hashPassword } from '../apps/server/src/security';

/** Non-auth UI tests get independent accounts without consuming the HTTP login quota.
 * Auth and account-switching specs still exercise real registration/login routes. */
export async function seedAccount(context: BrowserContext) {
  const directory = process.env.NEXUS_E2E_DATA_DIR;
  if (!directory || dirname(directory) !== tmpdir() || !basename(directory).startsWith('nexus-e2e-')) {
    throw new Error('Account fixtures require the isolated Playwright database');
  }
  const { hash, salt } = await hashPassword('fixture-password');
  const db = new DB(directory);
  let token: string;
  try {
    const user = db.createUser(`fixture_${crypto.randomUUID().slice(0, 20)}`, hash, salt, false);
    token = db.createSession(user.id);
  } finally { db.close(); }
  await context.addCookies([{
    name: 'cortex_session', value: token,
    url: `http://127.0.0.1:${process.env.E2E_PORT ?? '39901'}`,
    httpOnly: true, sameSite: 'Lax',
  }]);
}
