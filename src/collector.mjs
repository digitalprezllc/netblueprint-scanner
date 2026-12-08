// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// What the readers found, gathered in one place and written out as the import file. The readers
// hand values to it (an environment variable's value, a configuration's address) so that it can
// tell whether they point at another part of the same repository; a value itself is never kept in
// the result. What goes out is names: of services, data stores, variables, libraries and hosts.

import { DEFAULT_PORTS, ENGINE_CATEGORY, SECRET_STORE_REFERENCE } from './knowledge.mjs';
import { LIMITS } from './problem.mjs';

export const SCANNER = Object.freeze({ name: 'netblueprint-scanner', version: '0.1.0' });
export const FORMAT_VERSION = '1';

/** How far a port is reachable from, lowest first. */
const EXPOSURE = ['internal', 'published', 'node-port', 'load-balancer', 'ingress'];

/** The kinds of secret reference counted, in the order the file lists them. */
export const SECRET_KINDS = Object.freeze([
  'secret-value-in-file',
  'secret-named-variable',
  'secret-store-reference',
  'kubernetes-secret-reference',
  'kubernetes-secret-manifest',
  'sealed-secret',
  'compose-secret',
  'env-file-reference',
  'build-secret-mount',
]);

/** An id from any name: lower case letters, digits and single hyphens, 63 at most. */
export function idOf(name, fallback = 'service') {
  const id = String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');
  return id || fallback;
}

/** One line of plain text, cut to a length. */
export function line(text, max = 120) {
  // eslint-disable-next-line no-control-regex
  const plain = String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return plain.length <= max ? plain : plain.slice(0, max);
}

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9_-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*$/;
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|::1?|host\.docker\.internal)$/;

/** A port number from a value, or null. */
export function portOf(value) {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * The hosts a value names: URLs (`postgres://db:5432/x`, `jdbc:mysql://…`) and `host[:port]`
 * tokens, split on commas and spaces. User names, passwords, paths and queries are dropped here.
 * @returns {{ host: string, port: number | null, scheme: string | null }[]}
 */
export function hostsIn(value, { bare = true } = {}) {
  if (typeof value !== 'string' || value.length > 4000) return [];
  const found = [];
  for (const token of value.split(/[\s,;]+/)) {
    if (!token || token.includes('${') || token.includes('{{') || token.includes('$(')) continue;
    const url = /^(?:jdbc:)?([a-z][a-z0-9+.-]*):\/\//i.exec(token);
    if (url) {
      try {
        const parsed = new URL(token.replace(/^jdbc:/i, ''));
        const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
        if (host) found.push({ host, port: portOf(parsed.port), scheme: url[1].toLowerCase() });
      } catch {
        // Not a URL after all: nothing taken from it.
      }
      continue;
    }
    if (!bare) continue;
    const plain = /^([A-Za-z0-9][A-Za-z0-9_.-]*)(?::(\d{1,5}))?$/.exec(token);
    if (plain) found.push({ host: plain[1].toLowerCase(), port: portOf(plain[2]), scheme: null });
  }
  return found.filter((h) => HOST.test(h.host));
}

export function createCollector(repositoryName) {
  /** id -> { id, name, role: 'service' | 'store', engine, category, image, namespace, networks, ports, sources, secretReferences } */
  const entities = new Map();
  /** A name another part may use for an entity (a Kubernetes Service, a compose alias) -> id. */
  const aliases = new Map();
  /** A folder (relative, "" for the root) -> the id of the service built from it. */
  const folders = new Map();
  /** A Dockerfile's path -> the id of the compose service that builds it. */
  const dockerfiles = new Map();
  const connections = new Map();
  const outbound = new Map();
  const authLibraries = new Map();
  const dataLibraries = new Map();
  const secrets = new Map();
  const skipped = new Map();
  /** Values held only until the end, to find the parts of the repository they point at. */
  const pending = [];
  /** Edges by name (compose depends_on, links), resolved once every name is known. */
  const named = [];
  let filesRead = 0;

  const skip = (reason, count = 1) => skipped.set(reason, (skipped.get(reason) || 0) + count);

  /** The entity of this name, created on first sight. A data store stays one once it is seen to be. */
  function entity(name, source, { store = null, image = null, namespace = null } = {}) {
    const id = idOf(name);
    let found = entities.get(id);
    if (!found) {
      found = { id, name: line(name, 120) || id, role: 'service', engine: null, category: null, image: null, namespace: null, networks: new Set(), ports: new Map(), sources: new Set(), secretReferences: 0 };
      entities.set(id, found);
    }
    if (store) {
      found.role = 'store';
      found.engine ??= store.engine;
      found.category ??= store.category;
    }
    if (image && !found.image) found.image = line(image, 255);
    if (namespace && !found.namespace) found.namespace = line(namespace, 63);
    if (source) found.sources.add(line(source, 1024));
    alias(name, id);
    return found;
  }

  function alias(name, id) {
    const key = String(name ?? '').toLowerCase();
    if (key && !aliases.has(key)) aliases.set(key, id);
  }

  function port(target, number, { protocol = 'tcp', exposure = 'internal', source } = {}) {
    const value = portOf(number);
    if (!value || !target) return;
    const proto = /^(udp|sctp)$/i.test(protocol ?? '') ? protocol.toLowerCase() : 'tcp';
    const key = `${value}/${proto}`;
    const had = target.ports.get(key);
    if (!had) target.ports.set(key, { port: value, protocol: proto, exposure, source });
    else if (EXPOSURE.indexOf(exposure) > EXPOSURE.indexOf(had.exposure)) target.ports.set(key, { ...had, exposure, source });
  }

  function connect(from, to, { port: number = null, evidence, source }) {
    if (!from || !to || from === to) return;
    const key = `${from}\n${to}\n${number ?? ''}`;
    if (!connections.has(key)) connections.set(key, { from, to, ...(number ? { port: number } : {}), evidence, source });
  }

  function secret(kind, owner) {
    secrets.set(kind, (secrets.get(kind) || 0) + 1);
    if (owner) owner.secretReferences += 1;
  }

  /** How a value that sits under a secret's name is counted. The value is looked at, never kept. */
  function secretValue(value, owner, { example = false } = {}) {
    const text = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value);
    if (text && SECRET_STORE_REFERENCE.test(text)) secret('secret-store-reference', owner);
    else if (!example && text && !/^(\$\{|\$\(|#\{|%\(|\{\{|<|changeme$)/i.test(text)) secret('secret-value-in-file', owner);
    else secret('secret-named-variable', owner);
  }

  function resolve(host) {
    const name = host.toLowerCase();
    if (aliases.has(name)) return aliases.get(name);
    // A Kubernetes Service's full name: orders.shop.svc.cluster.local is "orders".
    const short = /^([a-z0-9-]+)\.[a-z0-9-]+\.svc(\.cluster\.local)?$/.exec(name) || /^([a-z0-9-]+)\.svc(\.cluster\.local)?$/.exec(name);
    if (short && aliases.has(short[1])) return aliases.get(short[1]);
    return null;
  }

  return {
    repositoryName,
    entity,
    alias,
    port,
    connect,
    secret,
    secretValue,
    skip,
    folders,
    dockerfiles,
    entities,
    countRead() {
      filesRead += 1;
    },
    /** An environment variable of `owner`: `value` is looked at once every name is known, then dropped. */
    variable(owner, name, value, source, { address = false } = {}) {
      if (!owner) return;
      pending.push({ owner: owner.id, name: line(name, 120), value: typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null, source, address, kind: 'environment' });
    },
    /** An address in a configuration file: a host there is configuration, and is written out. */
    address(owner, value, source, { bare = false } = {}) {
      if (!owner) return;
      for (const found of hostsIn(value, { bare })) pending.push({ owner: owner.id, found, source, kind: 'config' });
    },
    /** A connection by name, for when the other end may be declared later in the file. */
    edge(owner, name, evidence, source) {
      named.push({ owner: owner.id, name: String(name ?? ''), evidence, source });
    },
    library(kind, owner, entry) {
      const table = kind === 'auth' ? authLibraries : dataLibraries;
      const key = `${owner.id}\n${entry.ecosystem}\n${entry.library}`;
      if (!table.has(key)) table.set(key, { service: owner.id, ...entry, library: line(entry.library, 214), source: line(entry.source, 1024) });
    },
    owner(dir) {
      for (let folder = dir; ; folder = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '') {
        if (folders.has(folder)) return entities.get(folders.get(folder));
        if (folder === '') return null;
      }
    },
    /**
     * The service that stands for the repository as a whole, for a file that belongs to no other
     * service. Only when the repository declares none: otherwise such a file's secrets are counted
     * and its addresses, which belong to nothing found, are left out (null).
     */
    repository(source) {
      if (!folders.has('') && entities.size) return null;
      if (folders.has('')) return entities.get(folders.get(''));
      const made = entity(repositoryName, source);
      folders.set('', made.id);
      return made;
    },

    /** Everything found, as the import file. */
    finish({ scannedAt } = {}) {
      for (const edge of named) {
        const to = resolve(edge.name);
        if (to) connect(edge.owner, to, { evidence: edge.evidence, source: edge.source });
      }
      for (const item of pending) {
        if (item.kind === 'config') {
          const to = resolve(item.found.host);
          if (to) connect(item.owner, to, { port: item.found.port ?? defaultPort(to), evidence: 'config', source: item.source });
          // A bare word under a host-like key that names nothing here is not taken for a host.
          else if (!LOOPBACK.test(item.found.host) && (item.found.scheme || item.found.host.includes('.'))) {
            const call = { from: item.owner, host: item.found.host, ...(item.found.port ? { port: item.found.port } : {}), ...(item.found.scheme ? { scheme: item.found.scheme } : {}), evidence: 'config', source: item.source };
            const key = `${call.from}\n${call.host}\n${call.port ?? ''}`;
            if (!outbound.has(key)) outbound.set(key, call);
          }
          continue;
        }
        // An environment variable: its value may name another part of the repository. Only that
        // part's id is written; a value that names nothing here is dropped, and the variable's
        // name is what is written when the name says it is an address.
        const targets = item.value ? hostsIn(item.value).map((h) => ({ to: resolve(h.host), port: h.port })).filter((t) => t.to && t.to !== item.owner) : [];
        for (const t of targets) connect(item.owner, t.to, { port: t.port ?? defaultPort(t.to), evidence: 'environment', source: item.source });
        if (!targets.length && item.address) {
          const key = `${item.owner}\nenv:${item.name}`;
          if (!outbound.has(key)) outbound.set(key, { from: item.owner, envName: item.name, evidence: 'environment-name', source: item.source });
        }
      }
      pending.length = 0;

      // A library for a data store, in a service, when the repository runs exactly one store of
      // that engine: the service is taken to use it.
      for (const lib of dataLibraries.values()) {
        const stores = [...entities.values()].filter((e) => e.role === 'store' && e.engine === lib.engine);
        if (stores.length === 1) connect(lib.service, stores[0].id, { port: defaultPort(stores[0].id), evidence: 'library', source: lib.source });
      }

      function defaultPort(id) {
        const target = entities.get(id);
        if (!target) return null;
        const declared = [...target.ports.values()].map((p) => p.port);
        if (declared.length === 1) return declared[0];
        return target.role === 'store' ? (DEFAULT_PORTS[target.engine] ?? null) : null;
      }

      // A connection known only by name (depends_on) is dropped where the same two parts are also
      // known to connect on a port.
      for (const [key, c] of connections) if (c.port === undefined && [...connections.values()].some((o) => o !== c && o.from === c.from && o.to === c.to && o.port !== undefined)) connections.delete(key);

      const shape = (e) => {
        const out = { id: e.id, name: e.name };
        if (e.role === 'store') {
          out.engine = e.engine ?? 'unknown';
          out.category = e.category ?? ENGINE_CATEGORY[e.engine] ?? 'database';
        }
        if (e.image) out.image = e.image;
        if (e.namespace) out.namespace = e.namespace;
        if (e.networks.size) out.networks = [...e.networks].sort().slice(0, 50);
        out.ports = [...e.ports.values()].sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol)).slice(0, 200).map(({ port: p, protocol, exposure }) => ({ port: p, protocol, exposure }));
        out.sources = [...e.sources].sort().slice(0, 200);
        if (e.role === 'service') out.secretReferences = e.secretReferences;
        return out;
      };
      const capped = (list, limit, what) => {
        if (list.length > limit) skip(what, list.length - limit);
        return list.slice(0, limit);
      };
      const byId = (a, b) => (a.id < b.id ? -1 : 1);
      const all = [...entities.values()];
      const order = (a, b) => (a.from + (a.to ?? a.host ?? a.envName) + (a.port ?? '') < b.from + (b.to ?? b.host ?? b.envName) + (b.port ?? '') ? -1 : 1);
      const libs = (table) => [...table.values()].sort((a, b) => (a.service + a.library < b.service + b.library ? -1 : 1));
      const byKind = {};
      for (const kind of SECRET_KINDS) if (secrets.get(kind)) byKind[kind] = secrets.get(kind);

      const file = {
        netblueprintScan: FORMAT_VERSION,
        scanner: { ...SCANNER },
        ...(scannedAt ? { scannedAt } : {}),
        repository: { name: line(repositoryName, 120) || 'repository' },
        services: capped(all.filter((e) => e.role === 'service').sort(byId).map(shape), LIMITS.services, 'services past the most one file holds'),
        dataStores: capped(all.filter((e) => e.role === 'store').sort(byId).map(shape), LIMITS.dataStores, 'data stores past the most one file holds'),
        connections: capped([...connections.values()].sort(order), LIMITS.connections, 'connections past the most one file holds'),
        outboundCalls: capped([...outbound.values()].sort(order), LIMITS.outboundCalls, 'outbound calls past the most one file holds'),
        authLibraries: capped(libs(authLibraries), LIMITS.libraries, 'libraries past the most one file holds'),
        dataLibraries: capped(libs(dataLibraries), LIMITS.libraries, 'libraries past the most one file holds'),
        secretReferences: { total: [...secrets.values()].reduce((a, b) => a + b, 0), byKind },
        files: { read: filesRead, skipped: [...skipped.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([reason, count]) => ({ reason, count })) },
      };
      return file;
    },
  };
}
