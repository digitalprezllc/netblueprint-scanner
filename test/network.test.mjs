// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// The scanner opens no socket: its code imports no networking module except the guard that
// switches them off, the guard refuses every way of opening a connection, and the command line
// runs to the end under Node's permission model with read access only, no write, no process.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCANNER = path.join(HERE, '..');
const SRC = path.join(SCANNER, 'src');
const CLI = path.join(SRC, 'cli.mjs');
const FIXTURES = path.join(HERE, 'fixtures');

const NETWORK_MODULES = /^(node:)?(net|tls|dgram|dns|dns\/promises|http|https|http2|child_process|worker_threads|cluster|inspector)$/;

describe('the code', () => {
  const sources = readdirSync(SRC).filter((f) => f.endsWith('.mjs'));

  test('imports only Node built-ins and its own files, and networking only in the guard', () => {
    for (const name of sources) {
      const text = readFileSync(path.join(SRC, name), 'utf8');
      const imports = [...text.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm), ...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]/g), ...text.matchAll(/\brequire\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of imports) {
        assert.ok(spec.startsWith('./') || spec.startsWith('node:'), `${name} imports ${spec}, which is not a Node built-in or the scanner's own file`);
        if (name !== 'guard.mjs') assert.ok(!NETWORK_MODULES.test(spec), `${name} imports ${spec}`);
      }
      if (name !== 'guard.mjs') assert.ok(!/\b(fetch|WebSocket|XMLHttpRequest|EventSource)\s*\(/.test(text), `${name} calls a network function`);
    }
  });

  test('the package declares no dependency at all', () => {
    const pkg = JSON.parse(readFileSync(path.join(SCANNER, 'package.json'), 'utf8'));
    assert.deepEqual([pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, pkg.peerDependencies], [undefined, undefined, undefined, undefined]);
  });
});

describe('the guard', () => {
  test('refuses sockets, servers, name lookups, HTTP and fetch, and counts each attempt', () => {
    // In a child process, so the test runner's own process keeps its network.
    const probe = `
      import { forbidNetwork, networkAttempts } from ${JSON.stringify(new URL('../src/guard.mjs', import.meta.url).href)};
      import net, { connect } from 'node:net';
      import dgram from 'node:dgram';
      import dns from 'node:dns';
      import http from 'node:http';
      import https from 'node:https';
      import tls from 'node:tls';
      forbidNetwork();
      const tries = [
        () => net.connect(80, '192.0.2.1'),
        () => connect(80, '192.0.2.1'),
        () => new net.Socket().connect(80, '192.0.2.1'),
        () => net.createServer().listen(0),
        () => tls.connect(443, '192.0.2.1'),
        () => http.get('http://192.0.2.1/'),
        () => https.request('https://192.0.2.1/'),
        () => dgram.createSocket('udp4'),
        () => dns.lookup('example.invalid', () => {}),
        () => dns.promises.resolve('example.invalid'),
        () => fetch('http://192.0.2.1/'),
      ];
      let refused = 0;
      for (const t of tries) { try { await t(); } catch { refused += 1; } }
      process.stdout.write(JSON.stringify({ refused, attempts: networkAttempts(), total: tries.length }));
    `;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 0, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.refused, result.total);
    assert.ok(result.attempts >= result.total, `only ${result.attempts} attempts counted`);
  });
});

describe('the command line', () => {
  const confined = (repo, extra = []) =>
    spawnSync(process.execPath, ['--permission', `--allow-fs-read=${SCANNER}`, `--allow-fs-read=${repo}`, CLI, repo, '--no-time', ...extra], { encoding: 'utf8', timeout: 60_000 });

  test('scans with read access only: no write, no child process, no network attempt', () => {
    const run = confined(path.join(FIXTURES, 'shop'));
    assert.equal(run.status, 0, run.stderr);
    const file = JSON.parse(run.stdout);
    assert.equal(file.netblueprintScan, '1');
    assert.deepEqual(file.services.map((s) => s.id), ['api', 'web']);
    assert.match(run.stderr, /No value of any variable or secret is in the file/);
  });

  test('writes the time of the scan unless told not to', () => {
    const run = spawnSync(process.execPath, [CLI, path.join(FIXTURES, 'empty')], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(JSON.parse(run.stdout).scannedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  test('a wrong command line or a missing folder says what to do', () => {
    const missing = spawnSync(process.execPath, [CLI, path.join(FIXTURES, 'no-such-folder')], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /cannot be opened/);
    const unknown = spawnSync(process.execPath, [CLI, '--upload'], { encoding: 'utf8' });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown option --upload/);
  });
});
