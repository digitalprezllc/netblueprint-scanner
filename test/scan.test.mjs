// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// The scanner against small synthetic repositories in test/fixtures: what it finds, what it
// leaves out, and that no value of a variable, a secret or a setting reaches the file. Every
// fixture value meant to stay out of the file contains the word SENTINEL.

import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { hostsIn, idOf } from '../src/collector.mjs';
import { authCategory, dataEngine, dataStoreOfImage, imageName } from '../src/knowledge.mjs';
import { kindOf, scanRepository } from '../src/scan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(HERE, 'fixtures');
const scan = (name) => scanRepository(path.join(FIXTURES, name), { name });

const byId = (list, id) => list.find((x) => x.id === id);
const pairs = (file) => file.connections.map((c) => `${c.from}->${c.to}${c.port ? `:${c.port}` : ''} (${c.evidence})`).sort();

describe('a compose repository', () => {
  let file;
  let copy;
  before(() => {
    // A copy with folders the scanner must skip, which the repository's ignore rules keep out of git.
    copy = mkdtempSync(path.join(tmpdir(), 'nb-scan-'));
    cpSync(path.join(FIXTURES, 'shop'), path.join(copy, 'shop'), { recursive: true });
    const vendored = path.join(copy, 'shop', 'api', 'node_modules', 'passport-saml');
    mkdirSync(vendored, { recursive: true });
    writeFileSync(path.join(vendored, 'package.json'), JSON.stringify({ name: 'passport-saml', scripts: { start: 'x' }, dependencies: { mongodb: '1' } }));
    mkdirSync(path.join(copy, 'shop', '.git'));
    writeFileSync(path.join(copy, 'shop', '.git', 'config'), 'not read');
    file = scanRepository(path.join(copy, 'shop'), { name: 'shop' });
  });
  after(() => rmSync(copy, { recursive: true, force: true }));

  test('services are the compose services that are built, with their Dockerfiles and packages', () => {
    assert.deepEqual(file.services.map((s) => s.id), ['api', 'web']);
    assert.deepEqual(byId(file.services, 'api').sources, ['api/Dockerfile', 'api/package.json', 'docker-compose.yml']);
    assert.equal(byId(file.services, 'web').image, 'node');
  });

  test('data stores are recognized by their images, with their usual ports', () => {
    assert.deepEqual(file.dataStores.map((s) => [s.id, s.engine, s.category, s.image, s.ports[0].port]), [
      ['cache', 'redis', 'cache', 'redis', 6379],
      ['db', 'postgresql', 'database', 'postgres', 5432],
    ]);
  });

  test('listening ports say how far they are reachable from', () => {
    assert.deepEqual(byId(file.services, 'web').ports, [{ port: 3000, protocol: 'tcp', exposure: 'published' }]);
    assert.deepEqual(byId(file.services, 'api').ports, [{ port: 4000, protocol: 'tcp', exposure: 'internal' }]);
  });

  test('connections come from variables naming another service, and depends_on', () => {
    assert.deepEqual(pairs(file), ['api->cache:6379 (environment)', 'api->db:5432 (environment)', 'web->api:4000 (environment)']);
  });

  test('outbound calls: hosts from configuration, and only the names of address variables', () => {
    assert.deepEqual(
      file.outboundCalls.map((c) => c.host ?? `env:${c.envName}`),
      ['env:PAYMENTS_URL', 'api.payments.example', 'login.identity.example', 'smtp.mail.example'],
    );
    // The loopback address in the configuration is not a call out.
    assert.ok(!JSON.stringify(file.outboundCalls).includes('localhost'));
  });

  test('authentication libraries, from dependencies and not development dependencies', () => {
    assert.deepEqual(file.authLibraries.map((a) => `${a.service}:${a.library}:${a.category}`), [
      'api:bcrypt:password-hash',
      'api:jsonwebtoken:jwt',
      'api:passport:session',
      'api:passport-jwt:jwt',
      'web:next-auth:oidc',
    ]);
    assert.deepEqual(file.dataLibraries.map((a) => `${a.service}:${a.library}:${a.engine}`), ['api:ioredis:redis', 'api:pg:postgresql']);
  });

  test('secret references are counted by kind', () => {
    assert.deepEqual(file.secretReferences, {
      total: 8,
      byKind: { 'secret-value-in-file': 2, 'secret-named-variable': 3, 'compose-secret': 1, 'env-file-reference': 1, 'build-secret-mount': 1 },
    });
    assert.equal(byId(file.services, 'api').secretReferences, 6);
    assert.equal(byId(file.services, 'web').secretReferences, 1);
  });

  test('no value of a variable, secret or setting is in the file', () => {
    const json = JSON.stringify(file);
    assert.ok(!/SENTINEL/i.test(json), 'a value reached the file');
    assert.ok(!json.includes('postgres://'), 'a connection string reached the file');
    assert.ok(!json.includes('merchant'), 'a user name from a URL reached the file');
  });

  test('dependencies, version control and anchored YAML are skipped and counted', () => {
    assert.deepEqual(file.files.skipped, [
      { reason: 'YAML files with anchors or aliases, which the scanner does not follow', count: 1 },
      { reason: 'folders of dependencies or build output', count: 2 },
    ]);
    assert.ok(!file.authLibraries.some((a) => a.library === 'passport-saml'));
    assert.ok(!file.dataStores.some((s) => s.engine === 'mongodb'));
  });

  test('a library package with nothing to say is not a service', () => {
    assert.equal(byId(file.services, 'shop-shared'), undefined);
  });
});

describe('a Kubernetes and Helm repository', () => {
  let file;
  before(() => {
    file = scan('cluster');
  });

  test('workloads, charts and packages with a service of their own', () => {
    assert.deepEqual(file.services.map((s) => s.id), ['billing', 'notifier', 'orders', 'reports']);
    assert.equal(byId(file.services, 'orders').namespace, 'shop');
    assert.equal(byId(file.services, 'orders').image, 'shop/orders');
  });

  test('a Service and an Ingress carry exposure to the container port', () => {
    assert.deepEqual(byId(file.services, 'orders').ports, [{ port: 8080, protocol: 'tcp', exposure: 'ingress' }]);
    assert.deepEqual(byId(file.services, 'billing').ports, [{ port: 9000, protocol: 'tcp', exposure: 'load-balancer' }]);
  });

  test('stores from a StatefulSet image, a chart dependency and a sub-chart switched on', () => {
    assert.deepEqual(file.dataStores.map((s) => `${s.id}:${s.engine}`), ['billing-postgresql:postgresql', 'billing-redis:redis', 'orders-db:postgresql']);
  });

  test('a cluster DNS name and a configuration host resolve to the store', () => {
    assert.deepEqual(pairs(file), [
      'billing->billing-postgresql (chart-dependency)',
      'billing->billing-redis (chart-dependency)',
      'orders->orders-db:5432 (environment)',
      'reports->orders-db:5432 (config)',
    ]);
  });

  test("an address variable's value is never written, even when it is a public URL", () => {
    assert.deepEqual(file.outboundCalls.map((c) => `${c.from}:${c.envName ?? c.host}`), ['billing:LEDGER_URL', 'orders:PAYMENTS_ENDPOINT']);
    assert.ok(!JSON.stringify(file).includes('partner.example'));
  });

  test('Go and Python libraries', () => {
    assert.deepEqual(file.authLibraries.map((a) => `${a.service}:${a.library}`), ['notifier:github.com/golang-jwt/jwt/v5', 'notifier:golang.org/x/oauth2', 'reports:djangorestframework_simplejwt']);
    assert.deepEqual(file.dataLibraries.map((a) => `${a.service}:${a.engine}`), ['notifier:kafka', 'reports:postgresql']);
  });

  test('Kubernetes secrets, sealed secrets, an existing secret and a vault reference', () => {
    assert.deepEqual(file.secretReferences.byKind, {
      'secret-value-in-file': 1,
      'secret-named-variable': 1,
      'secret-store-reference': 1,
      'kubernetes-secret-reference': 4,
      'kubernetes-secret-manifest': 1,
      'sealed-secret': 1,
    });
    assert.ok(!/SENTINEL|U0VOVElORUw/.test(JSON.stringify(file)));
  });

  test('Helm templates are not read as manifests', () => {
    assert.deepEqual(file.files.skipped, [{ reason: "Helm templates, which are read through the chart's values", count: 1 }]);
  });
});

describe('a repository with one package and no deployment files', () => {
  test('the package is the service, and its configuration and .env names belong to it', () => {
    const file = scan('single');
    assert.deepEqual(file.services.map((s) => s.id), ['lonely-api']);
    assert.deepEqual(file.outboundCalls.map((c) => c.host ?? `env:${c.envName}`), ['env:DATABASE_URL', 'hooks.partner.example']);
    assert.deepEqual(file.secretReferences.byKind, { 'secret-value-in-file': 1, 'secret-named-variable': 1 });
    assert.ok(!JSON.stringify(file).includes('SENTINEL'));
  });

  test('a repository with nothing the scanner reads gives an empty file, not an error', () => {
    const file = scan('empty');
    assert.deepEqual([file.services, file.dataStores, file.connections, file.files.read], [[], [], [], 0]);
  });

  test("a real .env file's values never reach the file, only the names the rule allows", () => {
    // .env files are kept out of git, so this one is written into a copy of the fixture.
    const copy = mkdtempSync(path.join(tmpdir(), 'nb-scan-env-'));
    try {
      cpSync(path.join(FIXTURES, 'single'), copy, { recursive: true });
      writeFileSync(path.join(copy, '.env'), [
        'DATABASE_PASSWORD=SENTINEL-ENV-PASSWORD',
        'STRIPE_API_KEY=sk_live_SENTINEL-ENV-KEY',
        'JWT_SECRET="SENTINEL-ENV-JWT"',
        'DB_CONNECTION_STRING=Host=db.sentinel-cs.example;Username=SENTINEL-CS-USER;Password=SENTINEL-CS-PASSWORD',
        'PAYMENTS_URL=https://SENTINEL-ENV-USER:SENTINEL-ENV-URLPASS@pay.sentinel-host.example/v1?token=SENTINEL-ENV-QUERY',
        'export GREETING=SENTINEL-ENV-PLAIN',
        "FEATURE_FLAG='SENTINEL-ENV-QUOTED'",
        '',
      ].join('\n'));
      const file = scanRepository(copy, { name: 'single' });
      const json = JSON.stringify(file);
      assert.ok(!/SENTINEL|sentinel|sk_live|U0VOVElORUw/.test(json), 'a value from .env reached the file');
      // An address variable is written by name only; its host, user, password and query are not.
      assert.ok(file.outboundCalls.some((c) => c.envName === 'PAYMENTS_URL' && c.host === undefined));
      // Names of other variables are not written at all; secret-named ones are only counted.
      assert.ok(!json.includes('GREETING') && !json.includes('FEATURE_FLAG') && !json.includes('JWT_SECRET'));
      assert.ok(file.secretReferences.byKind['secret-value-in-file'] >= 4);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test('two scans of the same files are identical', () => {
    assert.deepEqual(scan('cluster'), scan('cluster'));
    assert.equal(scan('cluster').scannedAt, undefined);
  });
});

describe('what the scanner knows by name', () => {
  test('files by name only', () => {
    assert.equal(kindOf('Dockerfile'), 'dockerfile');
    assert.equal(kindOf('Dockerfile.worker'), 'dockerfile');
    assert.equal(kindOf('api.dockerfile'), 'dockerfile');
    assert.equal(kindOf('docker-compose.prod.yaml'), 'compose');
    assert.equal(kindOf('compose.yml'), 'compose');
    assert.equal(kindOf('requirements-dev.txt'), 'dependencies');
    assert.equal(kindOf('appsettings.Production.json'), 'config');
    assert.equal(kindOf('application-prod.properties'), 'config');
    assert.equal(kindOf('.env.local'), 'env');
    assert.equal(kindOf('main.go'), null);
    assert.equal(kindOf('index.js'), null);
  });

  test('images: registries, tags and digests are dropped', () => {
    assert.equal(imageName('registry.example:5000/team/app:1.0@sha256:abcdef'), 'team/app');
    assert.equal(imageName('docker.io/library/postgres:16'), 'postgres');
    assert.deepEqual(dataStoreOfImage('mcr.microsoft.com/mssql/server:2022-latest'), { engine: 'sqlserver', category: 'database' });
    assert.deepEqual(dataStoreOfImage('bitnami/kafka:3'), { engine: 'kafka', category: 'queue' });
    assert.equal(dataStoreOfImage('node:24-alpine'), null);
    assert.equal(dataStoreOfImage('${IMAGE}'), null);
  });

  test('libraries by ecosystem; Python names compare as PEP 503 says', () => {
    assert.equal(authCategory('pypi', 'Flask_Login'), 'session');
    assert.equal(authCategory('go', 'github.com/coreos/go-oidc/v3'), 'oidc');
    assert.equal(authCategory('npm', 'lodash'), null);
    assert.equal(dataEngine('go', 'github.com/jackc/pgx/v5'), 'postgresql');
  });

  test('hosts in a value lose their user, password, path and query', () => {
    assert.deepEqual(hostsIn('https://user:pw@api.example.org:8443/x?token=y'), [{ host: 'api.example.org', port: 8443, scheme: 'https' }]);
    assert.deepEqual(hostsIn('jdbc:postgresql://db:5432/app'), [{ host: 'db', port: 5432, scheme: 'postgresql' }]);
    assert.deepEqual(hostsIn('kafka-1:9092,kafka-2:9092').map((h) => h.host), ['kafka-1', 'kafka-2']);
    assert.deepEqual(hostsIn('${DB_HOST}'), []);
    assert.deepEqual(hostsIn('https://x.example', { bare: false }).length, 1);
    assert.deepEqual(hostsIn('plain', { bare: false }), []);
  });

  test('ids', () => {
    assert.equal(idOf('Orders API'), 'orders-api');
    assert.equal(idOf('***'), 'service');
  });
});
