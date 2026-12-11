/**
 * Private atomic file replacement, backups and restore helpers.
 *
 * Ported from `config::util::write_atomic` and the backup/restore path in
 * `extensions::deploy`:
 *
 *  1. resolve a symlinked target (never replace a user symlink),
 *  2. create a private (`0600`) temp file in the destination directory,
 *  3. write and fsync it,
 *  4. apply the existing file's mode (or a supplied/default mode),
 *  5. rename it over the target, then fsync the parent directory best-effort.
 *
 * Any failure removes the temp file and leaves the previous target intact, so
 * recovery means "the old bytes are still there". Backups are written with the
 * same private-temp + rename sequence.
 */

import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Atomic-write failure. */
export class AtomicWriteError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AtomicWriteError';
  }
}

/**
 * Filesystem seam.
 *
 * Production uses `nodeAtomicIo`; tests wrap it to inject write/rename
 * failures without monkey-patching `node:fs`.
 */
export interface AtomicIo {
  readonly openExclusive: (path: string, mode: number) => number;
  readonly write: (descriptor: number, data: Uint8Array) => void;
  readonly fsync: (descriptor: number) => void;
  readonly close: (descriptor: number) => void;
  readonly chmod: (path: string, mode: number) => void;
  readonly rename: (from: string, to: string) => void;
  /** Atomically create `to` only when it does not already exist. */
  readonly linkExclusive?: (from: string, to: string) => void;
  readonly unlink: (path: string) => void;
  readonly mkdir: (path: string) => void;
  readonly fsyncDirectory: (path: string) => void;
  readonly lstat: (path: string) => Stats | undefined;
  readonly statMode: (path: string) => number | undefined;
  readonly realpath: (path: string) => string;
}

function tryStatMode(path: string): number | undefined {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return undefined;
  }
}

function tryLstat(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

/** Production implementation of `AtomicIo`. */
export const nodeAtomicIo: AtomicIo = {
  openExclusive: (path, mode) => openSync(path, 'wx', mode),
  write: (descriptor, data) => writeFileSync(descriptor, data),
  fsync: (descriptor) => fsyncSync(descriptor),
  close: (descriptor) => closeSync(descriptor),
  chmod: (path, mode) => chmodSync(path, mode),
  rename: (from, to) => renameSync(from, to),
  linkExclusive: (from, to) => linkSync(from, to),
  unlink: (path) => unlinkSync(path),
  mkdir: (path) => mkdirSync(path, { recursive: true }),
  fsyncDirectory: (path) => {
    const descriptor = openSync(path, 'r');
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  },
  lstat: tryLstat,
  statMode: tryStatMode,
  realpath: (path) => realpathSync(path),
};

/** Options for `writeAtomic`. */
export interface AtomicWriteOptions {
  /** Mode for a newly created target; defaults to `0600`. */
  readonly defaultMode?: number;
  /** Force this mode instead of preserving the target's current mode. */
  readonly mode?: number;
  /** Fail if `path` already exists instead of replacing it. */
  readonly noReplace?: boolean;
  /** Refuse a symlink target instead of following it. */
  readonly rejectSymlink?: boolean;
  readonly io?: AtomicIo;
}

/**
 * Result of a completed atomic write.
 *
 * `durabilityWarning` is non-null only **after** the rename: the new bytes are
 * visible under the target name, but the parent directory could not be
 * fsynced, so the rename may not survive a power loss. A `null` value means
 * the write and its directory sync both succeeded. Failures *before* the
 * rename throw `AtomicWriteError` and leave the previous target untouched.
 */
export interface AtomicWriteOutcome {
  readonly committed: true;
  readonly durabilityWarning: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function tempPathFor(target: string): string {
  const parent = dirname(target);
  const name = basename(target) || 'file';
  return join(
    parent,
    `.${name}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`,
  );
}

/** Resolve a symlink target so a write never replaces the user's link. */
function effectiveTarget(
  path: string,
  io: AtomicIo,
  rejectSymlink = false,
): string {
  const info = io.lstat(path);
  if (info === undefined || !info.isSymbolicLink()) return path;
  if (rejectSymlink) {
    throw new AtomicWriteError(`Refusing symlink target ${path}`);
  }
  try {
    return io.realpath(path);
  } catch (error) {
    throw new AtomicWriteError(
      `Failed to resolve symlink ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

/**
 * Atomically replace `path` with `data`, reporting post-commit durability.
 *
 * Existing permissions are preserved; new files get `defaultMode` (or
 * `0600`). The function follows a symlinked target and writes through it.
 * Failures before the rename throw; a directory-fsync failure after the rename
 * is returned as `durabilityWarning` because the commit already happened.
 */
export function writeAtomicDetailed(
  path: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): AtomicWriteOutcome {
  const io = options.io ?? nodeAtomicIo;
  const target = options.noReplace
    ? path
    : effectiveTarget(path, io, options.rejectSymlink);
  const parent = dirname(target);
  const temp = tempPathFor(target);
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const mode =
    options.mode ?? io.statMode(target) ?? options.defaultMode ?? 0o600;

  let descriptor: number | undefined;
  let tempExists = false;
  let durabilityWarning: string | null = null;
  try {
    try {
      descriptor = io.openExclusive(temp, 0o600);
      tempExists = true;
    } catch (error) {
      throw new AtomicWriteError(
        `Failed to create temp file for ${target}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    try {
      io.write(descriptor, bytes);
      io.fsync(descriptor);
    } catch (error) {
      throw new AtomicWriteError(
        `Failed to write temp file for ${target}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    io.close(descriptor);
    descriptor = undefined;

    try {
      io.chmod(temp, mode);
    } catch (error) {
      throw new AtomicWriteError(
        `Failed to set mode on temp file for ${target}: ${messageOf(error)}`,
        { cause: error },
      );
    }

    try {
      if (options.noReplace) {
        if (io.linkExclusive === undefined) {
          throw new Error('atomic I/O does not support exclusive creation');
        }
        io.linkExclusive(temp, target);
        // The hard link is the commit point. A temp cleanup failure must not
        // turn a committed create into a reported write failure.
        try {
          io.unlink(temp);
          tempExists = false;
        } catch (error) {
          durabilityWarning =
            `created ${target} but could not remove temporary file ${temp}: ${messageOf(error)}`;
        }
      } else {
        replace(io, temp, target);
      }
    } catch (error) {
      throw new AtomicWriteError(
        `Failed to atomically replace ${target}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    tempExists = false;

    // The rename committed. A directory fsync failure from here on is a
    // durability warning, never a failed write: the new bytes are visible.
    try {
      io.fsyncDirectory(parent);
    } catch (error) {
      durabilityWarning =
        `committed ${target} but could not fsync its directory: ${messageOf(error)}; ` +
        'the rename is visible but its durability is unconfirmed';
    }
  } finally {
    if (descriptor !== undefined) {
      try {
        io.close(descriptor);
      } catch {
        // Ignore cleanup failure.
      }
    }
    if (tempExists) {
      try {
        io.unlink(temp);
      } catch {
        // Ignore cleanup failure; the previous target is intact.
      }
    }
  }
  return { committed: true, durabilityWarning };
}

/**
 * Atomically replace `path` with `data`.
 *
 * Compatibility wrapper for callers that only need success/failure; use
 * `writeAtomicDetailed` when a post-commit durability warning must be reported.
 */
export function writeAtomic(
  path: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  writeAtomicDetailed(path, data, options);
}

function replace(io: AtomicIo, from: string, to: string): void {
  try {
    io.rename(from, to);
  } catch (error) {
    if (process.platform !== 'win32') throw error;
    // Windows cannot reliably rename over an existing file.
    try {
      io.unlink(to);
    } catch {
      // The target may not exist.
    }
    io.rename(from, to);
  }
}

/** `<target>.bak`, matching the deploy transaction's backup name. */
export function backupPathFor(target: string): string {
  return `${target}.bak`;
}

/** Result of `writePrivateBackupDetailed`. */
export interface PrivateBackupOutcome {
  readonly path: string;
  readonly durabilityWarning: string | null;
}

/**
 * Write a private backup of `target` to `<target>.bak`, reporting durability.
 *
 * Backups are always `0600` from creation; an existing backup is replaced
 * atomically.
 */
export function writePrivateBackupDetailed(
  target: string,
  data: string | Uint8Array,
  options: { readonly io?: AtomicIo } = {},
): PrivateBackupOutcome {
  const io = options.io ?? nodeAtomicIo;
  const path = backupPathFor(target);
  const parent = dirname(path);
  const temp = tempPathFor(path);
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;

  try {
    io.mkdir(parent);
  } catch (error) {
    throw new AtomicWriteError(
      `Failed to create backup dir ${parent}: ${messageOf(error)}`,
      { cause: error },
    );
  }

  let descriptor: number | undefined;
  let tempExists = false;
  let durabilityWarning: string | null = null;
  try {
    try {
      descriptor = io.openExclusive(temp, 0o600);
      tempExists = true;
    } catch (error) {
      throw new AtomicWriteError(
        `Failed to create temp file for ${path}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    try {
      io.write(descriptor, bytes);
      io.fsync(descriptor);
    } catch (error) {
      throw new AtomicWriteError(
        `Failed to write temp file for ${path}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    io.close(descriptor);
    descriptor = undefined;

    try {
      replace(io, temp, path);
    } catch (error) {
      throw new AtomicWriteError(
        `Failed to install private backup ${path}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    tempExists = false;
    try {
      io.fsyncDirectory(parent);
    } catch (error) {
      durabilityWarning =
        `committed backup ${path} but could not fsync its directory: ${messageOf(error)}; ` +
        'its durability is unconfirmed';
    }
  } finally {
    if (descriptor !== undefined) {
      try {
        io.close(descriptor);
      } catch {
        // Ignore.
      }
    }
    if (tempExists) {
      try {
        io.unlink(temp);
      } catch {
        // Ignore.
      }
    }
  }
  return { path, durabilityWarning };
}

/** Write a private backup and return only its path. */
export function writePrivateBackup(
  target: string,
  data: string | Uint8Array,
  options: { readonly io?: AtomicIo } = {},
): string {
  return writePrivateBackupDetailed(target, data, options).path;
}

/** Bytes and permission bits captured before a replace. */
export interface FileSnapshot {
  readonly bytes: Buffer;
  readonly mode: number;
}

/**
 * Capture a regular file for rollback. Returns `undefined` when it does not
 * exist; a non-regular target is an error.
 */
export function readFileSnapshot(path: string): FileSnapshot | undefined {
  let stat: Stats;
  try {
    stat = statSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new AtomicWriteError(`Failed to stat ${path}: ${messageOf(error)}`, {
      cause: error,
    });
  }
  if (!stat.isFile()) {
    throw new AtomicWriteError(`${path} is not a regular file`);
  }
  try {
    return {
      bytes: readFileSync(path),
      mode: stat.mode & 0o777,
    };
  } catch (error) {
    throw new AtomicWriteError(`Failed to read ${path}: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

/**
 * Restore a captured snapshot, forcing the original permission bits.
 *
 * Recovery behavior: on failure the previous bytes remain; on success the
 * snapshot bytes and mode are back. The caller still decides whether runtime
 * state (core reload) was restored.
 */
export function restoreFileSnapshot(
  path: string,
  snapshot: FileSnapshot,
  options: { readonly io?: AtomicIo } = {},
): void {
  writeAtomic(path, snapshot.bytes, {
    mode: snapshot.mode,
    ...(options.io === undefined ? {} : { io: options.io }),
  });
}
