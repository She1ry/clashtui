/**
 * Managed storage paths and config-directory resolution.
 *
 * These names and the resolution precedence are part of the Rust contract
 * (`src/config.rs`, `src/config/util.rs`): the TypeScript port keeps the same
 * paths, so user data needs no migration when the launcher is switched.
 *
 * The resolver is pure: it does not create, canonicalize or inspect the
 * chosen directory. Task 2.2 owns creation, canonicalization and read-only
 * startup rules.
 */

import * as path from 'node:path';

/** Files and directories directly under the config root. */
export const CONFIG_FILE = 'config.yaml';
export const DATA_FILE = 'clashtui.db';
export const CORE_OVERRIDE_FILE = 'core_override_config.yaml';
export const THEME_FILE = 'theme.yaml';
export const KEYMAP_FILE = 'keymap.yaml';
export const LOG_FILE = 'clashtui.log';
export const EXTENSIONS_DIR = 'extensions';

/** Subdirectories under `mihomo/`. */
export const MIHOMO_DIR = 'mihomo';
export const PROFILE_YAMLS_DIR = 'profiles';
export const TEMPLATE_DIR = 'templates';
export const PROXY_PROVIDERS_DIR = 'proxy-providers';

/** All managed paths below a resolved config root. */
export interface ConfigPaths {
  readonly root: string;
  readonly configFile: string;
  readonly dataFile: string;
  readonly logFile: string;
  readonly themeFile: string;
  readonly keymapFile: string;
  readonly extensionsDir: string;
  readonly mihomoDir: string;
  readonly mihomoOverride: string;
  readonly mihomoProfiles: string;
  readonly mihomoTemplates: string;
}

/** Build the managed path set for an already-resolved root. */
export function configPaths(root: string): ConfigPaths {
  const mihomoDir = path.join(root, MIHOMO_DIR);
  return {
    root,
    configFile: path.join(root, CONFIG_FILE),
    dataFile: path.join(root, DATA_FILE),
    logFile: path.join(root, LOG_FILE),
    themeFile: path.join(root, THEME_FILE),
    keymapFile: path.join(root, KEYMAP_FILE),
    extensionsDir: path.join(root, EXTENSIONS_DIR),
    mihomoDir,
    mihomoOverride: path.join(mihomoDir, CORE_OVERRIDE_FILE),
    mihomoProfiles: path.join(mihomoDir, PROFILE_YAMLS_DIR),
    mihomoTemplates: path.join(mihomoDir, TEMPLATE_DIR),
  };
}

/** Resolution failure; the message mirrors the Rust context text. */
export class ConfigDirError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigDirError';
  }
}

/**
 * Inputs for config-directory resolution.
 *
 * `executableDir` is the directory the Rust binary would report through
 * `current_exe().parent()`; in Node it is the resolved directory of the CLI
 * entry script (`process.argv[1]`). Tests inject all filesystem probes.
 */
export interface ConfigDirResolverInput {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly executableDir: string;
  readonly isDirectory: (candidate: string) => boolean;
  /** `--config-dir=<DIR>` from the parsed CLI; `undefined` when absent. */
  readonly cliConfigDir?: string;
}

/**
 * Resolve the config root without touching the filesystem.
 *
 * Precedence (first match wins), matching `Cmds::from_env` +
 * `config::util::load_home_dir`:
 *  1. `--config-dir=<DIR>`
 *  2. `CLASHTUI_CONFIG_DIR`
 *  3. portable mode: `<executable-dir>/data` when it is an existing directory
 *  4. platform default (`XDG_CONFIG_HOME`/`HOME`, `APPDATA`, `~/.config`)
 */
export function resolveConfigDir(input: ConfigDirResolverInput): string {
  const join =
    input.platform === 'win32' ? path.win32.join : path.posix.join;

  if (input.cliConfigDir !== undefined) return input.cliConfigDir;

  const fromEnvironment = input.env['CLASHTUI_CONFIG_DIR'];
  if (fromEnvironment !== undefined) return fromEnvironment;

  if (input.executableDir.length === 0) {
    throw new ConfigDirError('Err finding exe_dir');
  }
  const portable = join(input.executableDir, 'data');
  if (input.isDirectory(portable)) return portable;

  switch (input.platform) {
    case 'linux': {
      const xdg = input.env['XDG_CONFIG_HOME'];
      if (xdg !== undefined) return join(xdg, 'clashtui');
      const home = input.env['HOME'];
      if (home !== undefined) return join(home, '.config', 'clashtui');
      throw new ConfigDirError('failed to load home dir');
    }
    case 'win32': {
      const appData = input.env['APPDATA'];
      if (appData !== undefined) return join(appData, 'clashtui');
      throw new ConfigDirError('failed to load home dir');
    }
    case 'darwin': {
      const home = input.env['HOME'];
      if (home !== undefined) return join(home, '.config', 'clashtui');
      throw new ConfigDirError('failed to load home dir');
    }
    default:
      throw new ConfigDirError('Not supported platform');
  }
}
