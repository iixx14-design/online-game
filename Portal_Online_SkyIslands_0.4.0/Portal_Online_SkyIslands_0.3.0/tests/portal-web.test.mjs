import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'portal-web');

test('Portal Player browser JavaScript parses and account controls are wired', async () => {
  const script = path.join(WEB, 'js', 'app.js');
  const syntax = spawnSync(process.execPath, ['--check', script], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr || syntax.stdout);
  const source = await readFile(script, 'utf8');
  const multiplayerScript = path.join(WEB, 'js', 'multiplayer.js');
  const multiplayerSyntax = spawnSync(process.execPath, ['--check', multiplayerScript], { encoding: 'utf8' });
  assert.equal(multiplayerSyntax.status, 0, multiplayerSyntax.stderr || multiplayerSyntax.stdout);
  const multiplayerSource = await readFile(multiplayerScript, 'utf8');
  assert.match(source, /function wireAccount\s*\(/);
  assert.match(source, /wireAccount\(\);/);
  const html = await readFile(path.join(WEB, 'index.html'), 'utf8');
  assert.match(html, /id="accountForm"/);
  assert.match(html, /id="accountLogoutButton"/);
  assert.match(html, /id="friendRequestForm"/);
  assert.match(html, /id="friendsList"/);
  assert.match(html, /id="incomingRequests"/);
  assert.match(html, /id="sessionList"/);
  assert.match(html, /id="quickJoinButton"/);
  assert.ok(multiplayerSource.includes('async quickJoin('));
  assert.match(source, /function loadSocial\s*\(/);
  assert.match(source, /wireAccount\(\);/);
});
