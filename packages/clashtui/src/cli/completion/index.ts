/**
 * Shell-completion entry point. The generated scripts are byte-compatible with
 * clap_complete 4.6.5 for the command model in `cli/model.ts`.
 */

import { basename, extname } from 'node:path';
import { COMPLETION_TREE } from './tree.js';
import type { CompletionNode } from './tree.js';
import { generateBash } from './bash.js';
import { generateElvish } from './elvish.js';
import { generateFish } from './fish.js';
import { generatePowerShell } from './powershell.js';
import { generateZsh } from './zsh.js';

export type CompletionShell = 'bash' | 'elvish' | 'fish' | 'powershell' | 'zsh';

export const COMPLETION_SHELLS: readonly CompletionShell[] = [
  'bash',
  'elvish',
  'fish',
  'powershell',
  'zsh',
];

export function isCompletionShell(value: string): value is CompletionShell {
  return (COMPLETION_SHELLS as readonly string[]).includes(value);
}

/** Generate the script for one shell. */
export function generateCompletion(
  shell: CompletionShell,
  root: CompletionNode = COMPLETION_TREE,
): string {
  switch (shell) {
    case 'bash':
      return generateBash(root);
    case 'elvish':
      return generateElvish(root);
    case 'fish':
      return generateFish(root);
    case 'powershell':
      return generatePowerShell(root);
    case 'zsh':
      return generateZsh(root);
  }
}

/**
 * Detect the shell from `$SHELL` like `clap_complete::Shell::from_env`.
 * Windows falls back to PowerShell only when `$SHELL` is unset.
 */
export function detectCompletionShell(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): CompletionShell | undefined {
  const shell = env['SHELL'];
  if (shell !== undefined) {
    const stem = extname(basename(shell)) === ''
      ? basename(shell)
      : basename(shell, extname(basename(shell)));
    switch (stem) {
      case 'bash':
      case 'zsh':
      case 'fish':
      case 'elvish':
      case 'powershell':
      case 'powershell_ise':
        return stem === 'powershell_ise' ? 'powershell' : stem;
      default:
        return undefined;
    }
  }
  return platform === 'win32' ? 'powershell' : undefined;
}
