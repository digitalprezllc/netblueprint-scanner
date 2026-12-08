// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// The scanner opens no connection: no network, no telemetry, no update check. This module is the
// only one that imports Node's networking modules, and it does so to switch them off before the
// scan starts. Every way to open a socket, resolve a name or fetch a URL throws instead, and the
// attempt is counted, so a refusal that some code caught and ignored still fails the run.
//
// The image also runs with `--network none`; this is the same rule held by the code itself.

import dgram from 'node:dgram';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

let attempts = 0;
let installed = false;

/** How many times anything tried to open a connection since the guard was installed. */
export function networkAttempts() {
  return attempts;
}

function refuse(what) {
  return function refused() {
    attempts += 1;
    throw new Error(`The scanner opens no network connection (${what} was refused).`);
  };
}

function replace(owner, name, what) {
  if (!owner || !(name in owner)) return;
  Object.defineProperty(owner, name, { value: refuse(what), writable: false, configurable: false, enumerable: false });
}

/** Switch every way of opening a connection off, for the rest of this process. Safe to call twice. */
export function forbidNetwork() {
  if (installed) return;
  installed = true;

  // The prototypes are the backstop: every client and server in Node ends at one of these.
  replace(net.Socket.prototype, 'connect', 'net.Socket.connect');
  replace(net.Server.prototype, 'listen', 'net.Server.listen');
  replace(dgram.Socket.prototype, 'bind', 'dgram.Socket.bind');
  replace(dgram.Socket.prototype, 'send', 'dgram.Socket.send');
  replace(dgram.Socket.prototype, 'connect', 'dgram.Socket.connect');

  for (const name of ['connect', 'createConnection', 'createServer']) replace(net, name, `net.${name}`);
  replace(dgram, 'createSocket', 'dgram.createSocket');
  for (const name of ['connect', 'createServer']) replace(tls, name, `tls.${name}`);
  for (const name of ['request', 'get', 'createServer']) {
    replace(http, name, `http.${name}`);
    replace(https, name, `https.${name}`);
  }
  for (const name of ['connect', 'createServer', 'createSecureServer']) replace(http2, name, `http2.${name}`);
  for (const name of ['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveMx', 'resolveNs', 'resolveSrv', 'resolveTxt', 'reverse']) {
    replace(dns, name, `dns.${name}`);
    replace(dns.promises, name, `dns.promises.${name}`);
  }
  // Named imports of the built-in modules see the replacements too.
  syncBuiltinESMExports();

  for (const name of ['fetch', 'WebSocket', 'EventSource']) {
    if (name in globalThis) Object.defineProperty(globalThis, name, { value: refuse(name), writable: false, configurable: false });
  }
}
