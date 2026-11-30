import { it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DB } from '../src/db';

it('waits for a concurrent process to finish its SQLite write before creating an account', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-db-lock-'));
  const db = new DB(directory);
  const writer = spawn(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    process.send('locked');
    setTimeout(() => {
      db.exec('COMMIT');
      db.close();
      process.disconnect();
    }, 250);
  `, join(directory, 'cortex.db')], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const finished = once(writer, 'exit');
  try {
    await once(writer, 'message');
    const user = db.createUser('contended-fixture', 'hash', 'salt', false);
    const token = db.createSession(user.id);
    expect(db.getSession(token)?.user_id).toBe(user.id);
    expect(db.countUsers()).toBe(1);
    expect((await finished)[0]).toBe(0);
  } finally {
    if (writer.exitCode === null) writer.kill();
    await finished;
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
