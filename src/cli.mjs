#!/usr/bin/env node
// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// The scanner's command line. It switches the network off for this process first, scans the
// repository folder it is given, and writes one JSON import file to standard output (or to the
// file named by --out). Messages go to standard error. It holds no key, sends nothing, and checks
// for no update.
//
//   node src/cli.mjs <repository folder> [--name <repository name>] [--out <file>] [--no-time]
//
// Exit codes: 0 written; 1 the command line is wrong; 2 the scan failed; 3 something tried to
// open a network connection.

import fs from 'node:fs';

import { forbidNetwork, networkAttempts } from './guard.mjs';
import { scanRepository } from './scan.mjs';
import { SCANNER } from './collector.mjs';

forbidNetwork();

const USAGE = `${SCANNER.name} ${SCANNER.version}
Reads a repository and writes a NetBlueprint scan file (JSON) for import into NetBlueprint Forge.

  node src/cli.mjs <repository folder> [--name <name>] [--out <file>] [--no-time]

  --repo <folder>  the repository folder (or give it as the first argument)
  --name <name>    the repository's name in the file (default: the folder's name)
  --out <file>     write the file here instead of to standard output
  --no-time        leave out the time of the scan, so two scans of the same files are identical
`;

function parse(argv) {
  const options = { repo: null, name: null, out: null, time: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value.`);
      i += 1;
      return argv[i];
    };
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--version') return { version: true };
    if (arg === '--repo') options.repo = value();
    else if (arg === '--name') options.name = value();
    else if (arg === '--out') options.out = value();
    else if (arg === '--no-time') options.time = false;
    else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}.`);
    else if (!options.repo) options.repo = arg;
    else throw new Error(`Only one repository folder can be scanned at a time (${arg}).`);
  }
  if (!options.repo) throw new Error('Name the repository folder to scan.');
  return options;
}

function main() {
  let options;
  try {
    options = parse(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`${SCANNER.version}\n`);
    return 0;
  }
  let stat;
  try {
    stat = fs.statSync(options.repo);
  } catch {
    stat = null;
  }
  if (!stat?.isDirectory()) {
    process.stderr.write(`The repository folder ${options.repo} cannot be opened. In the container, mount it read-only at /repo.\n`);
    return 1;
  }

  let file;
  try {
    file = scanRepository(options.repo, { name: options.name ?? undefined, scannedAt: options.time ? new Date().toISOString() : undefined });
  } catch (e) {
    process.stderr.write(`The scan failed: ${e.message}\n`);
    return 2;
  }
  if (networkAttempts() > 0) {
    process.stderr.write('Something in the scan tried to open a network connection, which the scanner never does. No file was written.\n');
    return 3;
  }
  const json = `${JSON.stringify(file, null, 2)}\n`;
  if (options.out) fs.writeFileSync(options.out, json, { encoding: 'utf8', flag: 'wx' });
  else process.stdout.write(json);
  const counts = `${file.services.length} services, ${file.dataStores.length} data stores, ${file.connections.length} connections, ${file.outboundCalls.length} outbound calls, ${file.secretReferences.total} secret references`;
  process.stderr.write(`Scanned ${file.files.read} files: ${counts}. No value of any variable or secret is in the file.\n`);
  return 0;
}

process.exitCode = main();
