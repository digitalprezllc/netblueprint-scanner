// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// The one kind of failure a reader of the scanner reports: a file it cannot read, said in words a
// person can act on. The message never quotes the file's content. A file that fails is counted as
// skipped and the scan goes on.

export class ScanProblem extends Error {
  /**
   * @param {string} code    a stable word (bad_yaml, yaml_alias, too_large …)
   * @param {string} message a sentence for the person who runs the scanner
   */
  constructor(code, message) {
    super(message);
    this.name = 'ScanProblem';
    this.code = code;
  }
}

/** The limits the scanner works within. Past one, a file or a folder is skipped and counted. */
export const LIMITS = Object.freeze({
  /** Files looked at in one repository, and folders deep. */
  files: 50_000,
  depth: 64,
  /** One file the scanner reads. Larger ones are counted and left alone. */
  fileBytes: 1024 * 1024,
  /** Values of one YAML document (the parser's own limit). */
  yamlValues: 400_000,
  /** What one import file may hold. The rest is counted, not written. */
  services: 500,
  dataStores: 500,
  connections: 2000,
  outboundCalls: 2000,
  libraries: 2000,
});
