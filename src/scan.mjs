// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// Scans one repository folder and returns the import file as an object. It reads files and
// nothing else: no network (guard.mjs), no process started, nothing written. The order matters:
// compose files and manifests name the services first, then Dockerfiles, dependency lists and
// configuration attach to the service whose folder they are in.

import path from 'node:path';

import { createCollector } from './collector.mjs';
import { finishKubernetes, isManifest, readChart, readCompose, readConfig, readDependencies, readDockerfile, readEnvFile, readKubernetes, readValues } from './readers.mjs';
import { listFiles, readText } from './walk.mjs';
import { parseYaml } from './yaml.mjs';

/** What kind of file the scanner takes this to be, from its name alone; null for one it leaves alone. */
export function kindOf(name) {
  if (/^(dockerfile|containerfile)(\.[\w.-]+)?$/i.test(name) || /\.(dockerfile|containerfile)$/i.test(name)) return 'dockerfile';
  if (/^(docker-)?compose(\.[\w.-]+)?\.ya?ml$/i.test(name)) return 'compose';
  if (name === 'Chart.yaml') return 'chart';
  if (name === 'package.json' || name === 'go.mod' || name === 'pyproject.toml' || /^requirements[\w.-]*\.(txt|in)$/i.test(name)) return 'dependencies';
  if (/^\.env(\.[\w.-]+)?$/i.test(name) || /^[\w.-]+\.env$/i.test(name)) return 'env';
  if (/^application[\w.-]*\.(ya?ml|properties)$/i.test(name) || /^appsettings[\w.-]*\.json$/i.test(name) || /^(config|settings)\.(json|ya?ml)$/i.test(name)) return 'config';
  if (/\.ya?ml$/i.test(name)) return 'yaml';
  return null;
}

const HELM_PLACEHOLDER = /\{\{-?\s*[.$\w"(]/;

/**
 * @param {string} root the repository's folder
 * @param {{ name?: string, scannedAt?: string }} options
 */
export function scanRepository(root, options = {}) {
  const name = options.name || path.basename(path.resolve(root)) || 'repository';
  const scan = createCollector(name);
  const files = listFiles(root, scan.skip);

  const charts = new Set(files.filter((f) => f.name === 'Chart.yaml').map((f) => f.dir));
  const chartOf = (dir) => {
    for (let d = dir; ; d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '') {
      if (charts.has(d)) return d;
      if (d === '') return null;
    }
  };

  const texts = new Map();
  const text = (file) => {
    if (!texts.has(file.rel)) {
      const value = readText(file, scan.skip);
      if (value !== null) scan.countRead();
      texts.set(file.rel, value);
    }
    return texts.get(file.rel);
  };
  /** Runs one reader on one file; a file it cannot read is counted, and the scan goes on. */
  const attempt = (file, read) => {
    const content = text(file);
    if (content === null) return;
    try {
      read(content);
    } catch (e) {
      if (e?.code === 'yaml_alias') scan.skip('YAML files with anchors or aliases, which the scanner does not follow');
      else if (e instanceof RangeError) scan.skip('files nested more deeply than the scanner reads');
      else scan.skip('files the scanner could not read as their kind');
    }
  };

  const ownerOf = (file) => scan.owner(file.dir) ?? scan.repository(file.rel);
  const byKind = (kind) => files.filter((f) => kindOf(f.name) === kind);
  const yamlFiles = byKind('yaml');

  // 1. Compose files and Kubernetes manifests name the services.
  for (const file of byKind('compose')) attempt(file, (content) => {
    for (const doc of parseYaml(content)) readCompose(scan, doc, file);
  });
  const state = { services: [], ingresses: [], workloads: [] };
  for (const file of yamlFiles) {
    const chart = chartOf(file.dir);
    if (chart !== null && (file.dir === `${chart}/templates` || file.dir.startsWith(`${chart}/templates/`) || file.dir === 'templates' && chart === '')) {
      scan.skip('Helm templates, which are read through the chart\'s values');
      continue;
    }
    if (chart !== null && file.dir === chart && /^values[\w.-]*\.ya?ml$/i.test(file.name)) continue;
    attempt(file, (content) => {
      if (HELM_PLACEHOLDER.test(content)) {
        scan.skip('templates with placeholders, which the scanner does not render');
        return;
      }
      const docs = parseYaml(content);
      if (docs.some(isManifest)) readKubernetes(scan, docs, file, state);
    });
  }
  finishKubernetes(scan, state);

  // 2. Helm charts: the chart is the service, its values say its image, ports and stores.
  for (const file of byKind('chart')) attempt(file, (content) => {
    const owner = readChart(scan, parseYaml(content)[0], file);
    if (!owner) return;
    for (const values of yamlFiles.filter((f) => f.dir === file.dir && /^values[\w.-]*\.ya?ml$/i.test(f.name))) {
      attempt(values, (v) => {
        for (const doc of parseYaml(v)) readValues(scan, doc, values, owner);
      });
    }
  });

  // 3. Dockerfiles, then what sits in a service's folder.
  for (const file of byKind('dockerfile')) attempt(file, (content) => readDockerfile(scan, content, file));
  for (const file of byKind('dependencies')) attempt(file, (content) => readDependencies(scan, content, file));
  for (const file of byKind('config')) attempt(file, (content) => readConfig(scan, content, file, ownerOf(file), parseYaml));
  for (const file of byKind('env')) attempt(file, (content) => readEnvFile(scan, content, file, ownerOf(file)));

  return scan.finish({ scannedAt: options.scannedAt });
}
