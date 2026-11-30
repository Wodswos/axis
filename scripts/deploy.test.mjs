import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const deployScript = fileURLToPath(new URL('./deploy.sh', import.meta.url));
const sshScript = fileURLToPath(new URL('./deploy-ssh.sh', import.meta.url));
const revision = 'a'.repeat(40);

function deployment(t, failure = '', main = revision) {
  const root = mkdtempSync(join(tmpdir(), 'nexus-cd-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const target = join(root, 'deployment');
  mkdirSync(bin);
  mkdirSync(join(target, 'data'), { recursive: true });
  writeFileSync(join(target, '.env.local'), 'COOKIE_SECURE=true\n');
  writeFileSync(join(target, 'docker-compose.yml'), 'services: {}\n');
  const log = join(root, 'calls.jsonl');
  writeFileSync(log, '');
  writeFileSync(join(bin, 'git'), `#!${process.execPath}
console.log(process.env.TEST_MAIN + '\\trefs/heads/main');
`, { mode: 0o700 });
  writeFileSync(join(bin, 'docker'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(args) + '\\n');
const has = s => args.includes(s);
const fail = process.env.TEST_FAILURE;
if (args[0] === 'build' && fail === 'build') process.exit(1);
if (args[0] === 'compose' && has('ps')) console.log('live-container');
if (args[0] === 'inspect') {
  if (has('{{.Image}}')) console.log('sha256:original');
  else if (has('{{.Config.Image}}')) console.log('cortex-cortex');
  else console.log('healthy');
}
if (args[0] === 'exec' && has('node')) {
  if (fail === 'preflight' && !has('live-container')) process.exit(1);
  if (fail === 'postflight' && has('live-container')) process.exit(1);
}
if (args[0] === 'compose' && has('stop') && fail === 'stop') process.exit(1);
if (args[0] === 'run' && has('--mount') && fail === 'backup') process.exit(1);
if (args[0] === 'compose' && has('up') && fail === 'replace') process.exit(1);
`, { mode: 0o700 });
  const result = spawnSync('bash', [deployScript, target, revision], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_LOG: log, TEST_FAILURE: failure,
      TEST_MAIN: main, NEXUS_MAIN_REPOSITORY: 'https://example.invalid/repo.git' },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(result.error);
  return { result, target, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}
const composeCommand = (calls, command) => calls.findIndex(args => args[0] === 'compose' && args.includes(command));

test('successful deployment backs up the stopped service before replacement and checks both origins', t => {
  const { result, target, calls } = deployment(t);
  assert.equal(result.status, 0, result.stderr);
  const stop = composeCommand(calls, 'stop');
  const backup = calls.findIndex(args => args[0] === 'run' && args.includes('--mount'));
  const replace = composeCommand(calls, 'up');
  assert(stop > 0 && backup > stop && replace > backup);
  assert(calls[backup].includes(`type=bind,src=${target}/data,dst=/backup/data,readonly`));
  assert(calls[backup].at(-1).includes('tar czpf /out/data.tgz -C /backup data'));
  assert(calls.slice(0, stop).some(args => args[0] === 'tag' && args[1] === 'sha256:original'));
  const smokeChecks = calls.filter(args => args[0] === 'exec' && args.includes('node'));
  assert.equal(smokeChecks.length, 3);
  assert.equal(smokeChecks.at(-1).at(-1), 'http://115.190.3.4:30090');
  assert.equal(composeCommand(calls, 'start'), -1);
  assert.equal(readFileSync(join(target, '.env.local'), 'utf8'), 'COOKIE_SECURE=true\n');
});

for (const failure of ['build', 'preflight']) {
  test(`${failure} failure leaves production running`, t => {
    const { result, calls } = deployment(t, failure);
    assert.notEqual(result.status, 0);
    assert.equal(composeCommand(calls, 'stop'), -1);
    assert.equal(composeCommand(calls, 'up'), -1);
  });
}
for (const failure of ['stop', 'backup']) {
  test(`${failure} failure restarts the original container without replacing it`, t => {
    const { result, calls } = deployment(t, failure);
    assert.notEqual(result.status, 0);
    assert(composeCommand(calls, 'start') > composeCommand(calls, 'stop'));
    assert.equal(composeCommand(calls, 'up'), -1);
    assert(!calls.some(args => args[0] === 'tag' && args[1] === `cortex-release:${revision}`));
  });
}
for (const failure of ['replace', 'postflight']) {
  test(`${failure} failure reports recovery information without restoring old data`, t => {
    const { result, calls } = deployment(t, failure);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Preserve current data/);
    assert.equal(composeCommand(calls, 'start'), -1);
    assert(!calls.some(args => args[0] === 'run' && args.at(-1).includes('tar x')));
  });
}
test('an older queued merge cannot overwrite a newer main deployment', t => {
  const { result, calls } = deployment(t, '', 'b'.repeat(40));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Skipping superseded revision/);
  assert(!calls.some(args => args[0] === 'build'));
  assert.equal(composeCommand(calls, 'stop'), -1);
});
test('the SSH entry point rejects shell commands and non-SHA refs before accessing the host', () => {
  for (const command of ['', 'bash', 'deploy main', `deploy ${revision}; id`, `deploy ${revision}\nwhoami`]) {
    const result = spawnSync('bash', [sshScript], { env: { ...process.env, SSH_ORIGINAL_COMMAND: command }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Only deploy/);
  }
});
