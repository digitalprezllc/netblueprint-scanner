// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// One reader for each kind of file the scanner looks at: compose files, Kubernetes manifests, Helm
// charts' values, Dockerfiles, the dependency lists of npm, Python and Go, service configuration
// files and environment files. Each tells the collector what it saw; none follows a call graph in
// source code, and none keeps a value.

import path from 'node:path';

import { ADDRESS_NAME, authCategory, dataEngine, dataStoreOfImage, ENGINE_CATEGORY, imageName, SECRET_NAME } from './knowledge.mjs';
import { idOf, portOf } from './collector.mjs';

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const join = (dir, rel) => path.posix.normalize(path.posix.join(dir || '.', String(rel ?? '.').replace(/\\/g, '/'))).replace(/^\.\/?$/, '').replace(/^\.\//, '').replace(/\/$/, '');

/** A variable of a service, by its name: a secret's name is counted, an address's name kept for the end. */
function variable(scan, owner, name, value, source, { example = false } = {}) {
  const key = str(name).trim();
  if (!key || key.length > 200) return;
  const address = ADDRESS_NAME.test(key);
  if (!address && SECRET_NAME.test(key)) {
    // POSTGRES_PASSWORD_FILE holds where the secret is, not the secret.
    scan.secretValue(value, owner, { example: example || /(_FILE|_PATH)$/i.test(key) });
    return;
  }
  scan.variable(owner, key, example ? null : value, source, { address });
}

// ---- compose -------------------------------------------------------------------------------

/** One entry of a compose service's `ports`: the container's port, and whether the host publishes it. */
function composePort(entry) {
  if (isObject(entry)) {
    const loopback = /^127\.|^localhost$/.test(str(entry.host_ip));
    return { port: portOf(entry.target), protocol: str(entry.protocol) || 'tcp', exposure: entry.published !== undefined && !loopback ? 'published' : 'internal' };
  }
  const text = str(entry).trim();
  const proto = /\/(tcp|udp|sctp)$/i.exec(text)?.[1] ?? 'tcp';
  const parts = text.replace(/\/(tcp|udp|sctp)$/i, '').split(':');
  const container = parts.pop().split('-')[0];
  const loopback = parts.length === 2 && /^127\.|^localhost$/.test(parts[0]);
  // "8080" alone is published on a port the host picks; "127.0.0.1:8080:80" only to this machine.
  return { port: portOf(container), protocol: proto, exposure: loopback ? 'internal' : 'published' };
}

export function readCompose(scan, doc, file) {
  if (!isObject(doc) || !isObject(doc.services)) return false;
  for (const [name, service] of Object.entries(doc.services)) {
    if (!isObject(service)) continue;
    const store = service.build ? null : dataStoreOfImage(service.image);
    const image = imageName(service.image) || null;
    const owner = scan.entity(name, file.rel, { store, image });
    if (service.container_name) scan.alias(str(service.container_name), owner.id);
    if (service.hostname) scan.alias(str(service.hostname), owner.id);

    if (service.build) {
      const context = typeof service.build === 'string' ? service.build : str(service.build.context) || '.';
      const folder = join(file.dir, context);
      if (!scan.folders.has(folder)) scan.folders.set(folder, owner.id);
      const dockerfile = isObject(service.build) && str(service.build.dockerfile) ? join(folder, service.build.dockerfile) : join(folder, 'Dockerfile');
      scan.dockerfiles.set(dockerfile, owner.id);
    }
    for (const entry of list(service.ports)) {
      const p = composePort(entry);
      scan.port(owner, p.port, { protocol: p.protocol, exposure: p.exposure, source: file.rel });
    }
    for (const entry of list(service.expose)) scan.port(owner, str(entry).split('/')[0], { source: file.rel });
    if (store && !owner.ports.size) {
      // A data store image listens on its usual port without saying so.
      const usual = { postgresql: 5432, mysql: 3306, mariadb: 3306, mongodb: 27017, redis: 6379, rabbitmq: 5672, kafka: 9092 }[store.engine];
      if (usual) scan.port(owner, usual, { source: file.rel });
    }

    const networks = Array.isArray(service.networks) ? service.networks : isObject(service.networks) ? Object.keys(service.networks) : [];
    for (const network of networks) if (str(network)) owner.networks.add(str(network).slice(0, 63));
    if (isObject(service.networks)) for (const settings of Object.values(service.networks)) for (const a of list(settings?.aliases)) scan.alias(str(a), owner.id);

    const depends = Array.isArray(service.depends_on) ? service.depends_on : isObject(service.depends_on) ? Object.keys(service.depends_on) : [];
    for (const dep of depends) scan.edge(owner, str(dep), 'depends-on', file.rel);
    for (const link of list(service.links)) scan.edge(owner, str(link).split(':')[0], 'link', file.rel);

    if (Array.isArray(service.environment)) {
      for (const entry of service.environment) {
        const text = str(entry);
        const at = text.indexOf('=');
        variable(scan, owner, at < 0 ? text : text.slice(0, at), at < 0 ? undefined : text.slice(at + 1), file.rel);
      }
    } else if (isObject(service.environment)) {
      for (const [key, value] of Object.entries(service.environment)) variable(scan, owner, key, value === null ? undefined : value, file.rel);
    }
    const envFiles = service.env_file === undefined ? [] : Array.isArray(service.env_file) ? service.env_file : [service.env_file];
    for (let i = 0; i < envFiles.length; i += 1) scan.secret('env-file-reference', owner);
    for (let i = 0; i < list(service.secrets).length; i += 1) scan.secret('compose-secret', owner);
  }
  return true;
}

// ---- Kubernetes ----------------------------------------------------------------------------

const WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'ReplicationController', 'Job', 'CronJob', 'Pod', 'DeploymentConfig']);

export const isManifest = (doc) => isObject(doc) && typeof doc.apiVersion === 'string' && typeof doc.kind === 'string';

function podSpecOf(doc) {
  if (doc.kind === 'Pod') return { spec: doc.spec, labels: doc.metadata?.labels };
  if (doc.kind === 'CronJob') return { spec: doc.spec?.jobTemplate?.spec?.template?.spec, labels: doc.spec?.jobTemplate?.spec?.template?.metadata?.labels };
  return { spec: doc.spec?.template?.spec, labels: doc.spec?.template?.metadata?.labels };
}

/** Reads the manifests of one file into `state`; Services and Ingresses are matched in `finishKubernetes`. */
export function readKubernetes(scan, docs, file, state) {
  let any = false;
  const queue = [...docs];
  while (queue.length) {
    const doc = queue.shift();
    if (!isManifest(doc)) continue;
    any = true;
    if (doc.kind === 'List' || doc.kind.endsWith('List')) {
      queue.push(...list(doc.items));
      continue;
    }
    const name = str(doc.metadata?.name);
    const namespace = str(doc.metadata?.namespace) || null;
    if (doc.kind === 'Secret') scan.secret('kubernetes-secret-manifest');
    else if (doc.kind === 'SealedSecret') scan.secret('sealed-secret');
    else if (doc.kind === 'ExternalSecret' || doc.kind === 'SecretProviderClass') scan.secret('secret-store-reference');
    else if (doc.kind === 'Service' && name) state.services.push({ name, namespace, spec: isObject(doc.spec) ? doc.spec : {}, source: file.rel });
    else if (doc.kind === 'Ingress') state.ingresses.push({ namespace, spec: isObject(doc.spec) ? doc.spec : {}, source: file.rel });
    else if (WORKLOADS.has(doc.kind) && name) {
      const { spec, labels } = podSpecOf(doc);
      if (!isObject(spec)) continue;
      const containers = list(spec.containers).filter(isObject);
      const store = containers.map((c) => dataStoreOfImage(c.image)).find(Boolean) ?? null;
      const image = containers.map((c) => imageName(c.image)).find(Boolean) ?? null;
      const owner = scan.entity(name, file.rel, { store, image, namespace });
      state.workloads.push({ id: owner.id, namespace, labels: isObject(labels) ? labels : {} });
      for (const container of containers) {
        for (const p of list(container.ports)) if (isObject(p)) scan.port(owner, p.containerPort, { protocol: str(p.protocol), source: file.rel });
        for (const env of list(container.env)) {
          if (!isObject(env)) continue;
          if (isObject(env.valueFrom)) {
            if (env.valueFrom.secretKeyRef) scan.secret('kubernetes-secret-reference', owner);
            continue;
          }
          variable(scan, owner, env.name, env.value, file.rel);
        }
        for (const from of list(container.envFrom)) if (isObject(from) && from.secretRef) scan.secret('kubernetes-secret-reference', owner);
      }
      for (const volume of list(spec.volumes)) {
        if (!isObject(volume)) continue;
        if (volume.secret) scan.secret('kubernetes-secret-reference', owner);
        for (const source of list(volume.projected?.sources)) if (isObject(source) && source.secret) scan.secret('kubernetes-secret-reference', owner);
        if (volume.csi?.driver === 'secrets-store.csi.k8s.io') scan.secret('secret-store-reference', owner);
      }
    }
  }
  return any;
}

export function finishKubernetes(scan, state) {
  const portMaps = new Map();
  for (const service of state.services) {
    const selector = isObject(service.spec.selector) ? service.spec.selector : null;
    const matches = selector && Object.keys(selector).length
      ? state.workloads.filter((w) => (!service.namespace || !w.namespace || service.namespace === w.namespace) && Object.entries(selector).every(([k, v]) => str(w.labels[k]) === str(v)))
      : [];
    const type = str(service.spec.type);
    const exposure = type === 'LoadBalancer' ? 'load-balancer' : type === 'NodePort' ? 'node-port' : 'internal';
    let targets = matches.map((m) => scan.entities.get(m.id));
    if (!targets.length) {
      if (type === 'ExternalName') continue;
      // A Service whose pods are made elsewhere (a chart, an operator): it stands for them.
      targets = [scan.entity(service.name, service.source, { namespace: service.namespace })];
    }
    const map = new Map();
    for (const target of targets) {
      scan.alias(service.name, target.id);
      if (service.namespace) scan.alias(`${service.name}.${service.namespace}`, target.id);
      for (const p of list(service.spec.ports)) {
        if (!isObject(p)) continue;
        const inner = portOf(p.targetPort) ?? portOf(p.port);
        scan.port(target, inner, { protocol: str(p.protocol), exposure, source: service.source });
        if (portOf(p.port)) map.set(portOf(p.port), inner);
        if (str(p.name)) map.set(str(p.name), inner);
      }
    }
    portMaps.set(`${service.namespace ?? ''}/${service.name}`, { targets, map });
  }

  for (const ingress of state.ingresses) {
    const backends = [];
    const take = (backend) => {
      if (!isObject(backend)) return;
      if (isObject(backend.service)) backends.push({ name: str(backend.service.name), port: backend.service.port?.number ?? backend.service.port?.name });
      else if (backend.serviceName) backends.push({ name: str(backend.serviceName), port: backend.servicePort });
    };
    take(ingress.spec.defaultBackend ?? ingress.spec.backend);
    for (const rule of list(ingress.spec.rules)) for (const p of list(rule?.http?.paths)) take(p?.backend);
    for (const backend of backends) {
      const found = portMaps.get(`${ingress.namespace ?? ''}/${backend.name}`) ?? portMaps.get(`/${backend.name}`) ?? [...portMaps.entries()].find(([k]) => k.endsWith(`/${backend.name}`))?.[1];
      if (!found) continue;
      const inner = found.map.get(portOf(backend.port) ?? str(backend.port)) ?? portOf(backend.port);
      for (const target of found.targets) scan.port(target, inner, { exposure: 'ingress', source: ingress.source });
    }
  }
}

// ---- Helm ----------------------------------------------------------------------------------

/** A chart's own file: its name stands for the service, and its dependencies may be data stores. */
export function readChart(scan, doc, file) {
  if (!isObject(doc) || !str(doc.name)) return null;
  const owner = scan.entity(str(doc.name), file.rel);
  if (!scan.folders.has(file.dir)) scan.folders.set(file.dir, owner.id);
  for (const dep of list(doc.dependencies)) {
    if (!isObject(dep)) continue;
    const engine = chartEngine(str(dep.name));
    if (!engine) continue;
    const store = scan.entity(`${str(doc.name)}-${str(dep.alias) || str(dep.name)}`, file.rel, { store: { engine, category: ENGINE_CATEGORY[engine] ?? 'database' } });
    scan.connect(owner.id, store.id, { evidence: 'chart-dependency', source: file.rel });
  }
  return owner;
}

const CHART_ENGINES = { postgresql: 'postgresql', 'postgresql-ha': 'postgresql', mysql: 'mysql', mariadb: 'mariadb', mongodb: 'mongodb', redis: 'redis', 'redis-cluster': 'redis', valkey: 'redis', memcached: 'memcached', rabbitmq: 'rabbitmq', kafka: 'kafka', elasticsearch: 'elasticsearch', opensearch: 'opensearch', cassandra: 'cassandra', minio: 'minio', nats: 'nats' };
const chartEngine = (name) => CHART_ENGINES[String(name).toLowerCase()] ?? null;

/** Walks a tree of configuration: every leaf with the path of keys to it. */
function* leaves(value, keys = [], depth = 0) {
  if (depth > 40) return;
  if (Array.isArray(value)) for (const item of value) yield* leaves(item, keys, depth + 1);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) yield* leaves(v, [...keys, k], depth + 1);
  else yield { keys, value };
}

export function readValues(scan, doc, file, owner) {
  if (!isObject(doc)) return;
  owner.sources.add(file.rel);
  const image = isObject(doc.image) ? str(doc.image.repository) : str(doc.image);
  if (image) {
    const store = dataStoreOfImage(image);
    scan.entity(owner.name, null, { store, image: imageName(image) || null });
  }
  const service = isObject(doc.service) ? doc.service : {};
  const type = str(service.type);
  const exposure = type === 'LoadBalancer' ? 'load-balancer' : type === 'NodePort' ? 'node-port' : 'internal';
  scan.port(owner, service.targetPort ?? service.port, { exposure, source: file.rel });
  for (const p of list(service.ports)) if (isObject(p)) scan.port(owner, p.targetPort ?? p.port, { exposure, source: file.rel });
  if (isObject(doc.ingress) && doc.ingress.enabled === true) for (const p of owner.ports.values()) scan.port(owner, p.port, { protocol: p.protocol, exposure: 'ingress', source: file.rel });

  // Sub-charts switched on in the values (bitnami's postgresql, redis …) are data stores the chart runs.
  for (const [key, settings] of Object.entries(doc)) {
    const engine = chartEngine(key);
    if (!engine || !isObject(settings) || settings.enabled !== true) continue;
    const store = scan.entity(`${owner.name}-${key}`, file.rel, { store: { engine, category: ENGINE_CATEGORY[engine] ?? 'database' } });
    scan.connect(owner.id, store.id, { evidence: 'chart-dependency', source: file.rel });
  }

  for (const envKey of ['env', 'extraEnv', 'extraEnvVars', 'environment']) {
    const env = doc[envKey];
    if (Array.isArray(env)) for (const e of env) if (isObject(e) && !e.valueFrom) variable(scan, owner, e.name, e.value, file.rel);
    if (Array.isArray(env)) for (const e of env) if (isObject(e) && e.valueFrom?.secretKeyRef) scan.secret('kubernetes-secret-reference', owner);
    if (isObject(env)) for (const [k, v] of Object.entries(env)) if (!isObject(v)) variable(scan, owner, k, v, file.rel);
  }
  configTree(scan, doc, file, owner, { skipTop: new Set(['env', 'extraEnv', 'extraEnvVars', 'environment', 'image', 'service', 'ingress']) });
}

// ---- configuration files -------------------------------------------------------------------

const HOST_KEY = /^(host|hostname|server|servers|endpoint|address|bootstrap[._-]?servers|brokers?|nodes)$/i;

/** Every leaf of a configuration tree: a secret's name is counted, an address is kept as configuration. */
function configTree(scan, doc, file, owner, { skipTop = new Set() } = {}) {
  for (const { keys, value } of leaves(doc)) {
    if (keys.length && skipTop.has(keys[0])) continue;
    const key = str(keys[keys.length - 1]);
    configValue(scan, keys.join('.'), key, value, file, owner);
  }
}

function configValue(scan, fullKey, key, value, file, owner) {
  if (typeof value !== 'string' && typeof value !== 'number') return;
  const text = str(value);
  // A chart's "existingSecret" names a Kubernetes Secret: a reference, not a value.
  if (/^existing[-_]?secret/i.test(key)) {
    if (text) scan.secret('kubernetes-secret-reference', owner);
    return;
  }
  // A .NET or ODBC connection string names its server and may hold its password.
  if (/(^|;)\s*(server|host|data source|address)\s*=/i.test(text)) {
    for (const m of text.matchAll(/(?:^|;)\s*(?:server|host|data source|address)\s*=\s*(?:tcp:)?([^;,]+)(?:,(\d+))?/gi)) scan.address(owner, m[2] ? `${m[1].trim()}:${m[2]}` : m[1].trim(), file.rel, { bare: true });
    if (/(^|;)\s*(password|pwd)\s*=\s*[^;\s]/i.test(text)) scan.secretValue(text.replace(/^.*?(?:password|pwd)\s*=\s*/i, ''), owner);
    return;
  }
  if (!ADDRESS_NAME.test(key) && SECRET_NAME.test(key) && !/(url|uri|endpoint|host|file|path|location|enabled|expir|ttl|length|header|name|type)$/i.test(key)) {
    scan.secretValue(text, owner);
    return;
  }
  if (/^(?:jdbc:)?[a-z][a-z0-9+.-]*:\/\//i.test(text)) scan.address(owner, text, file.rel);
  else if (HOST_KEY.test(key) || /(^|[._-])(host|hostname|endpoint|url|uri)$/i.test(key)) scan.address(owner, text, file.rel, { bare: true });
}

export function readConfig(scan, text, file, owner, parseYaml) {
  let docs;
  if (/\.json$/i.test(file.name)) docs = [JSON.parse(text)];
  else if (/\.properties$/i.test(file.name)) {
    for (const raw of text.split(/\r\n|\n|\r/)) {
      const lineText = raw.trim();
      if (!lineText || lineText.startsWith('#') || lineText.startsWith('!')) continue;
      const m = /^([^=:\s]+)\s*[=:]\s*(.*)$/.exec(lineText);
      if (m) configValue(scan, m[1], m[1].split('.').pop(), m[2], file, owner);
    }
    return;
  } else docs = parseYaml(text);
  for (const doc of docs) configTree(scan, doc, file, owner);
}

/** `.env` files: names, and values only to see whether they name another part of the repository. */
export function readEnvFile(scan, text, file, owner) {
  const example = /\.(example|sample|template|dist|defaults?)$/i.test(file.name) || /^example\.env$/i.test(file.name);
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    const value = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    variable(scan, owner, m[1], value, file.rel, { example });
  }
}

// ---- Dockerfiles ---------------------------------------------------------------------------

export function readDockerfile(scan, text, file) {
  const id = scan.dockerfiles.get(file.rel) ?? scan.folders.get(file.dir);
  const suffix = /^(?:dockerfile|containerfile)\.([\w.-]+)$/i.exec(file.name)?.[1] ?? /^([\w.-]+)\.(?:dockerfile|containerfile)$/i.exec(file.name)?.[1];
  const base = file.dir ? file.dir.split('/').pop() : scan.repositoryName;
  const owner = id ? scan.entities.get(id) : scan.entity(suffix ? `${base}-${suffix}` : base, null);
  owner.sources.add(file.rel);
  if (!id && !suffix && !scan.folders.has(file.dir)) scan.folders.set(file.dir, owner.id);

  // Continuation lines joined, comments dropped.
  const instructions = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  let lastFrom = null;
  for (const instruction of instructions) {
    const m = /^([A-Za-z]+)\s+(.*)$/.exec(instruction);
    if (!m) continue;
    const word = m[1].toUpperCase();
    const rest = m[2];
    if (word === 'FROM') lastFrom = rest.replace(/--platform=\S+\s+/i, '').split(/\s+/)[0];
    else if (word === 'EXPOSE') for (const token of rest.split(/\s+/)) scan.port(owner, token.split('/')[0], { protocol: token.split('/')[1], source: file.rel });
    else if (word === 'ENV' || word === 'ARG') {
      const pairs = /^[A-Za-z_][\w.-]*\s+[^=]*$/.test(rest) && word === 'ENV' ? [[rest.split(/\s+/)[0], rest.slice(rest.indexOf(' ') + 1)]] : [...rest.matchAll(/([A-Za-z_][\w.-]*)(?:=("[^"]*"|'[^']*'|\S*))?/g)].map((p) => [p[1], p[2]]);
      for (const [name, value] of pairs) variable(scan, owner, name, value === undefined ? undefined : value.replace(/^(['"])(.*)\1$/, '$2'), file.rel);
    } else if (word === 'RUN') {
      for (const mount of rest.matchAll(/--mount=(\S+)/g)) if (/(^|,)type=secret(,|$)/.test(mount[1])) scan.secret('build-secret-mount', owner);
    }
  }
  const store = dataStoreOfImage(lastFrom);
  if (store) scan.entity(owner.name, null, { store });
  if (lastFrom && !owner.image) owner.image = imageName(lastFrom) || null;
}

// ---- dependency lists ----------------------------------------------------------------------

/** @returns {{ name: string, ecosystem: string, libraries: string[], runnable: boolean }} */
export function dependencies(text, file) {
  if (file.name === 'package.json') {
    const doc = JSON.parse(text);
    if (!isObject(doc)) return null;
    const libraries = [...Object.keys(isObject(doc.dependencies) ? doc.dependencies : {}), ...Object.keys(isObject(doc.optionalDependencies) ? doc.optionalDependencies : {})];
    return { name: str(doc.name).replace(/^@[^/]+\//, ''), ecosystem: 'npm', libraries, runnable: Boolean(doc.scripts?.start || doc.bin) };
  }
  if (file.name === 'go.mod') {
    const module = /^module\s+(\S+)/m.exec(text)?.[1] ?? '';
    const libraries = [];
    for (const block of text.matchAll(/^require\s*\(([\s\S]*?)^\)/gm)) for (const l of block[1].split('\n')) if (/^\s*[\w.-]+\.[\w.-]+\//.test(l)) libraries.push(l.trim().split(/\s+/)[0]);
    for (const m of text.matchAll(/^require\s+([\w.-]+\.[\w./-]+)\s/gm)) libraries.push(m[1]);
    return { name: module.split('/').pop(), ecosystem: 'go', libraries, runnable: true };
  }
  if (file.name === 'pyproject.toml') {
    const libraries = [];
    let section = '';
    let inArray = false;
    for (const raw of text.split(/\r?\n/)) {
      const l = raw.replace(/\s+#.*$/, '').trim();
      const header = /^\[([^\]]+)\]$/.exec(l);
      if (header) {
        section = header[1];
        inArray = false;
        continue;
      }
      if (section === 'project' && /^dependencies\s*=\s*\[/.test(l)) inArray = !l.includes(']');
      if (section === 'project' && (inArray || /^dependencies\s*=/.test(l))) for (const m of l.matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)/g)) libraries.push(m[1]);
      if (inArray && l.includes(']')) inArray = false;
      if (/^tool\.poetry\.dependencies$/.test(section)) {
        const key = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(l)?.[1];
        if (key && key.toLowerCase() !== 'python') libraries.push(key);
      }
    }
    const name = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(text)?.[1] ?? '';
    return { name, ecosystem: 'pypi', libraries, runnable: false };
  }
  // requirements*.txt
  const libraries = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.replace(/\s+#.*$/, '').trim();
    if (!l || l.startsWith('#') || l.startsWith('-')) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(l);
    if (m) libraries.push(m[1]);
  }
  return { name: '', ecosystem: 'pypi', libraries, runnable: false };
}

export function readDependencies(scan, text, file) {
  const found = dependencies(text, file);
  if (!found) return;
  const auth = [];
  const data = [];
  for (const library of [...new Set(found.libraries)]) {
    const category = authCategory(found.ecosystem, library);
    if (category) auth.push({ library, category });
    const engine = dataEngine(found.ecosystem, library);
    if (engine) data.push({ library, engine });
  }
  let owner = scan.owner(file.dir);
  if (!owner) {
    // A package that runs on its own, or that authenticates or stores something, is a service of
    // its own; a library package with neither is not.
    if (!found.runnable && !auth.length && !data.length) return;
    owner = scan.entity(found.name || (file.dir ? file.dir.split('/').pop() : scan.repositoryName), null);
    if (!scan.folders.has(file.dir)) scan.folders.set(file.dir, owner.id);
  }
  owner.sources.add(file.rel);
  for (const a of auth) scan.library('auth', owner, { library: a.library, ecosystem: found.ecosystem, category: a.category, source: file.rel });
  for (const d of data) scan.library('data', owner, { library: d.library, ecosystem: found.ecosystem, engine: d.engine, category: ENGINE_CATEGORY[d.engine] ?? 'database', source: file.rel });
}

export { idOf };
