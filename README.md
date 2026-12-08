<p align="center">
  <img src=".github/assets/digitalprez-mark.svg" alt="DigitalPrez" width="96" height="96">
</p>

<h1 align="center">NetBlueprint Scanner</h1>

<p align="center">
  Map a code repository's services, ports and connections, without your code or secrets ever leaving your machine.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache%202.0-cc4a00" alt="Licence: Apache 2.0"></a>
  <a href="https://github.com/digitalprezllc/netblueprint-scanner/pkgs/container/netblueprint-scanner"><img src="https://img.shields.io/badge/image-ghcr.io%20%C2%B7%200.1.0-4f4f4f" alt="Image: ghcr.io, version 0.1.0"></a>
  <img src="https://img.shields.io/badge/node-24%2B-4f4f4f" alt="Node.js 24 or later">
  <img src="https://img.shields.io/badge/network-none-cc4a00" alt="Network: none">
</p>

<p align="center"><img src=".github/assets/rule.svg" alt="" width="880" height="4"></p>

The NetBlueprint scanner reads a repository's deployment files (compose, Kubernetes, Helm, Dockerfiles, package
manifests, configuration and `.env` files) and writes one JSON file, the **NetBlueprint scan file**. That file is a map:
services, the ports they listen on, how they reach each other and the outside world, the data stores they use, and how
many secrets they refer to.

Upload the file to [NetBlueprint Forge](https://digitalprez.com/products/netblueprint-forge) with **Import From Another
Tool**, and it becomes a draft threat model whose every element is a suggestion until you confirm it. Forge's public
README, with its demo, is at [digitalprezllc/netblueprint-forge](https://github.com/digitalprezllc/netblueprint-forge).

**Why it runs on your side.** Your source code and your secrets never leave your network. The scanner opens no network
connection, sends no telemetry, checks for no update and holds no key. The file holds names only, and you can read every
byte of it before you upload it.

It has no third-party dependency: everything is Node.js 24 and its built-in modules (`bom.json` is its CycloneDX SBOM).

## Quick Start

**With Node.js 24 or later**, from a clone of this repository:

```sh
node src/cli.mjs /path/to/repository > netblueprint-scan.json
```

**With Docker**, the repository mounted read-only and no network:

```sh
docker run --rm --network none --read-only -v /path/to/repository:/repo:ro \
  ghcr.io/digitalprezllc/netblueprint-scanner:0.1.0 > netblueprint-scan.json
```

| Option | What it does |
| - | - |
| `--name <name>` | The repository's name in the file; the folder's name by default |
| `--out <file>` | Write there instead of standard output; an existing file is never overwritten |
| `--no-time` | Leave out the time of the scan, so two scans of the same files are identical |

A one-line summary goes to standard error. In Docker, add the options after the image name.

## What It Reads

| Files | What it takes |
| - | - |
| `docker-compose*.yml`, `compose*.yaml` | Services, published and exposed ports, `depends_on` and `links`, variables, `env_file`, compose secrets, networks; a service with a data store's image and no build is a data store |
| Kubernetes manifests (`*.yaml`, `*.yml`) | Workloads, container ports, Services matched to workloads by selector (NodePort and LoadBalancer exposure), Ingress backends, variables, Secret references, Secret, SealedSecret and ExternalSecret objects |
| Helm charts | `Chart.yaml` (the chart is the service; dependencies such as `postgresql` or `redis` are data stores), `values*.yaml` (image, service port and type, ingress, sub-charts switched on, variables, `existingSecret`). Templates are not rendered and are counted as skipped |
| `Dockerfile`, `Containerfile`, `*.dockerfile` | `EXPOSE`, `ENV` and `ARG` names, `RUN --mount=type=secret`, the final image |
| `package.json`, `requirements*.txt`, `pyproject.toml`, `go.mod` | Authentication libraries and data store libraries (`dependencies`, not `devDependencies`) |
| `application*.yml`, `application*.properties`, `appsettings*.json`, `config.*`, `settings.*` | Hosts in URLs and in `host`-like settings, connection strings' servers, secret-named settings counted |
| `.env`, `.env.*`, `*.env` | Variable names: an address's name is an outbound call, a secret's name is counted |

It skips `.git`, `node_modules`, `vendor`, virtual environments and build output, follows no link, reads no file larger
than 1 MB, and looks at 50,000 files at most. It reads no application source code and builds no call graph. YAML anchors
and aliases are not followed; a file that uses them is counted as skipped.

## What the File Holds

| Holds | Never holds |
| - | - |
| Services, their images and listening ports, and how far each port is exposed | The value of any variable, setting or secret |
| Connections between parts of the repository | Passwords, tokens, keys or connection-string credentials |
| Outbound calls: the **name** of an address variable (`PAYMENTS_URL`), or a host from a configuration file as host, port and scheme | The user name, password, path or query of any URL |
| Data stores, and authentication and data store libraries | Names of variables that are neither addresses nor secrets |
| Secret references **counted** by kind, in total and per service | Your source code |

A value is looked at only to see whether it names another part of the same repository
(`DATABASE_URL=postgres://…@db:5432/…` connects the service to `db`); only that part's name is written. If your
internal host names are themselves sensitive, read the `outboundCalls` list before you upload the file.

The file's format is described by [`schema/netblueprint-scan-1.schema.json`](schema/netblueprint-scan-1.schema.json)
(format 1, root key `netblueprintScan`).

## No Network, Three Locks

| Lock | How |
| - | - |
| **In code** | `src/guard.mjs` switches off every way Node has of opening a socket, resolving a name or fetching a URL before the scan starts; if anything tries, the run fails (exit code 3) without writing |
| **In the process** | The image runs under Node's permission model with read access to `/repo` and its own code only: no write, no child process, no add-on |
| **In the container** | `--network none` and `--read-only`, as the unprivileged `node` user |

## Tests

```sh
npm test
```

The fixtures in `test/fixtures` are small synthetic repositories. Every value that must stay out of the file contains
the word `SENTINEL`, and the tests check that it never appears, including from a real `.env` file holding a password, a
live-looking key, a connection string and a URL with credentials. `test/network.test.mjs` checks that no file imports a
networking module, that the guard refuses each way, and that the command line runs with read access only.

## Licence and Security

Licensed under the [Apache License, Version 2.0](LICENSE); see [NOTICE](NOTICE).

Found a way a value could reach the file, or a way the scanner could reach the network? Please report it privately to
support@digitalprez.com, as [SECURITY.md](SECURITY.md) describes, rather than in a public issue.

<p align="center"><img src=".github/assets/rule.svg" alt="" width="880" height="4"></p>

<p align="center">
  Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.<br>
  "NetBlueprint Forge" and "DigitalPrez" are trademarks of DigitalPrez, LLC.
</p>
