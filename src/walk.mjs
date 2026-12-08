// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// Lists the files of a repository the scanner may look at. It follows no link, never leaves the
// folder it was given, skips folders of dependencies and build output, and stops at fixed limits.
// It reads nothing but folder listings; the readers open the files they need.

import fs from 'node:fs';
import path from 'node:path';

import { LIMITS } from './problem.mjs';

/** Folders that hold other people's code or build output, not the repository's own deployment. */
const SKIPPED_FOLDERS = new Set(['.git', '.hg', '.svn', 'node_modules', 'bower_components', 'vendor', '.venv', 'venv', '__pycache__', '.tox', '.terraform', '.idea', '.vscode', 'dist', 'target', 'bin', 'obj', '.next', '.nuxt', 'coverage', '.gradle', '.mvn']);

/**
 * @param {string} root the repository's folder
 * @param {(reason: string, count?: number) => void} skip counts what was left alone, by reason
 * @returns {{ rel: string, abs: string, name: string, dir: string }[]} files in a stable order
 */
export function listFiles(root, skip) {
  const files = [];
  const stack = [{ abs: root, rel: '', depth: 0 }];
  while (stack.length) {
    const folder = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(folder.abs, { withFileTypes: true });
    } catch {
      skip('folders the scanner could not open');
      continue;
    }
    // A Python virtual environment can have any name; its marker file says what it is.
    if (folder.rel && entries.some((entry) => entry.isFile() && entry.name === 'pyvenv.cfg')) {
      skip('folders of dependencies or build output');
      continue;
    }
    const folders = [];
    for (const entry of entries) {
      const rel = folder.rel ? `${folder.rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        skip('links, which the scanner does not follow');
      } else if (entry.isDirectory()) {
        if (SKIPPED_FOLDERS.has(entry.name)) skip('folders of dependencies or build output');
        else if (folder.depth + 1 > LIMITS.depth) skip('folders nested more deeply than the scanner reads');
        else folders.push({ abs: path.join(folder.abs, entry.name), rel, depth: folder.depth + 1 });
      } else if (entry.isFile()) {
        if (files.length >= LIMITS.files) skip('files past the most one scan looks at');
        else files.push({ rel, abs: path.join(folder.abs, entry.name), name: entry.name, dir: folder.rel });
      }
    }
    // Last pushed is first walked: reversed, so folders are walked in name order.
    folders.sort((a, b) => (a.rel < b.rel ? 1 : -1));
    stack.push(...folders);
  }
  return files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/**
 * The file's text, or null when it is too large, not text, or cannot be read (each counted).
 * @param {{ abs: string }} file
 */
export function readText(file, skip) {
  let size;
  try {
    const stat = fs.lstatSync(file.abs);
    if (!stat.isFile()) return null;
    size = stat.size;
  } catch {
    skip('files the scanner could not open');
    return null;
  }
  if (size > LIMITS.fileBytes) {
    skip('files larger than 1 MB');
    return null;
  }
  let bytes;
  try {
    bytes = fs.readFileSync(file.abs);
  } catch {
    skip('files the scanner could not open');
    return null;
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    skip('files that are not text in UTF-8');
    return null;
  }
  if (text.includes('\u0000')) {
    skip('files that are not text in UTF-8');
    return null;
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
