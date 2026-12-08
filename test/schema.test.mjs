// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// Every file the scanner writes for the fixtures meets the published schema, and the schema
// refuses what the file must never hold.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { scanRepository } from '../src/scan.mjs';
import { check } from './schema-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(readFileSync(path.join(HERE, '..', 'schema', 'netblueprint-scan-1.schema.json'), 'utf8'));
const FIXTURES = path.join(HERE, 'fixtures');

describe('the published schema', () => {
  for (const name of readdirSync(FIXTURES)) {
    test(`the scan of ${name} meets it`, () => {
      const file = scanRepository(path.join(FIXTURES, name), { name, scannedAt: '2026-12-08T12:00:00.000Z' });
      assert.deepEqual(check(SCHEMA, file), []);
    });
  }

  test('refuses a value, an unknown key, a wrong version and an outbound call with neither host nor name', () => {
    const file = scanRepository(path.join(FIXTURES, 'shop'), { name: 'shop' });
    const broken = structuredClone(file);
    broken.netblueprintScan = '2';
    broken.services[0].environment = { DB_PASSWORD: 'x' };
    broken.outboundCalls.push({ from: 'api', evidence: 'config', source: 'x' });
    broken.secretReferences.byKind.values = 1;
    const problems = check(SCHEMA, broken);
    assert.ok(problems.some((p) => p.startsWith('$.netblueprintScan')));
    assert.ok(problems.some((p) => p.includes('unexpected environment')));
    assert.ok(problems.some((p) => p.includes('oneOf')));
    assert.ok(problems.some((p) => p.includes('unexpected values')));
  });

  test('carries the copyright line and the scanner\'s licence, Apache 2.0', () => {
    assert.equal(SCHEMA.$comment, 'Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved. Licensed under the Apache License, Version 2.0: https://www.apache.org/licenses/LICENSE-2.0');
  });
});
