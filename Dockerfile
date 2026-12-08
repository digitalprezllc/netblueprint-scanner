# Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
# The NetBlueprint scanner, run by a customer on their own machine against their own repository:
#
#   docker run --rm --network none --read-only -v /path/to/repo:/repo:ro <image> > netblueprint-scan.json
#
# It runs as the image's unprivileged "node" user, reads only /repo and its own code (Node's
# permission model: no file written, no process started, no add-on loaded), refuses every network
# call in code as well (src/guard.mjs), and writes the scan file to standard output. It holds no
# key and has no telemetry or update check. The base image is pinned by digest (Node 24.23.0 on
# Alpine, read 2026-12-08); move the pin when Node 24 or Alpine ships a fix.
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54

LABEL org.opencontainers.image.title="NetBlueprint Scanner" \
      org.opencontainers.image.description="Reads a repository's deployment files and writes a NetBlueprint scan file. No network." \
      org.opencontainers.image.vendor="DigitalPrez, LLC" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.source="https://github.com/digitalprezllc/netblueprint-scanner" \
      org.opencontainers.image.version="0.1.0"

WORKDIR /app
COPY package.json LICENSE NOTICE ./
COPY src ./src
COPY schema ./schema

USER node

# /repo and /repo/* both: a folder grant covers what is inside it on current Node releases, and the
# wildcard form is what earlier ones read. Neither grants anything outside /repo and /app.
ENTRYPOINT ["node", "--permission", "--allow-fs-read=/app", "--allow-fs-read=/app/*", "--allow-fs-read=/repo", "--allow-fs-read=/repo/*", "/app/src/cli.mjs", "--repo", "/repo"]
