/**
 * clap-like completion command tree.
 *
 * The parse model is the source of truth; this layer adds clap's built-in
 * help/version flags and the two help-subcommand shapes clap_complete sees:
 *
 *   profile help [update|select|list|help]
 *   help profile [update|select|list]
 *
 * The direct help subcommand mirrors its parent plus `help`; the help-walker
 * target mirrors only the parent's real children (no nested `help`).
 */

import {
  HELP_SUBCOMMAND_ABOUT,
  ROOT_COMMAND,
  commandHasLongHelp,
} from '../model.js';
import type { CommandSpec, OptionSpec, PossibleValue } from '../model.js';

export type CompletionValueHint =
  | 'anyPath'
  | 'filePath'
  | 'dirPath'
  | 'other';

export interface CompletionOption {
  readonly short?: string;
  readonly long: string;
  readonly help: string;
  readonly takesValue: boolean;
  readonly valueName?: string;
  readonly possible?: readonly PossibleValue[];
  readonly valueHint?: CompletionValueHint;
  readonly count?: boolean;
  readonly optionalValue?: boolean;
  readonly requireEquals?: boolean;
}

export interface CompletionNode {
  readonly name: string;
  /** Human path, e.g. `clashtui profile update`. */
  readonly binPath: string;
  readonly path: readonly string[];
  readonly about: string;
  readonly options: readonly CompletionOption[];
  readonly subcommands: readonly CompletionNode[];
}

function optionFromSpec(option: OptionSpec): CompletionOption {
  return {
    ...(option.short === undefined ? {} : { short: option.short }),
    long: option.long,
    help: option.help,
    takesValue: option.valueName !== undefined,
    ...(option.valueName === undefined ? {} : { valueName: option.valueName }),
    ...(option.possible === undefined ? {} : { possible: option.possible }),
    ...(option.valueHint === undefined ? {} : { valueHint: option.valueHint }),
    ...(option.count === undefined ? {} : { count: option.count }),
    ...(option.optionalValue === undefined
      ? {}
      : { optionalValue: option.optionalValue }),
    ...(option.requireEquals === undefined
      ? {}
      : { requireEquals: option.requireEquals }),
  };
}

function helpFlag(command: CommandSpec): CompletionOption {
  return {
    short: 'h',
    long: 'help',
    help: commandHasLongHelp(command)
      ? "Print help (see more with '--help')"
      : 'Print help',
    takesValue: false,
  };
}

const VERSION_FLAG: CompletionOption = {
  short: 'V',
  long: 'version',
  help: 'Print version',
  takesValue: false,
};

function optionsFor(spec: CommandSpec): CompletionOption[] {
  const options = spec.options.map(optionFromSpec);
  if (spec.hasHelpFlag) options.push(helpFlag(spec));
  if (spec.hasVersionFlag) options.push(VERSION_FLAG);
  return options;
}

/** A leaf help target (no flags, no children). */
function helpLeaf(
  parentPath: readonly string[],
  name = 'help',
): CompletionNode {
  const path = [...parentPath, name];
  return {
    name,
    binPath: path.join(' '),
    path,
    about: HELP_SUBCOMMAND_ABOUT,
    options: [],
    subcommands: [],
  };
}

/**
 * A help-walker target: mirrors `spec`'s real subcommands, never adds a nested
 * `help` child.
 */
function helpTarget(
  spec: CommandSpec,
  parentPath: readonly string[],
): CompletionNode {
  const path = [...parentPath, spec.name];
  return {
    name: spec.name,
    binPath: path.join(' '),
    path,
    about: spec.about,
    options: [],
    subcommands: spec.subcommands.map((child) => helpTarget(child, path)),
  };
}

/** The `help` subcommand directly under `spec`. */
function directHelp(
  spec: CommandSpec,
  parentPath: readonly string[],
): CompletionNode {
  const path = [...parentPath, 'help'];
  const children: CompletionNode[] = spec.subcommands.map((child) =>
    helpTarget(child, path),
  );
  children.push(helpLeaf(path));
  return {
    name: 'help',
    binPath: path.join(' '),
    path,
    about: HELP_SUBCOMMAND_ABOUT,
    options: [],
    subcommands: children,
  };
}

function realNode(
  spec: CommandSpec,
  parentPath: readonly string[],
): CompletionNode {
  const path = [...parentPath, spec.name];
  const subcommands = spec.subcommands.map((child) => realNode(child, path));
  if (subcommands.length > 0) {
    subcommands.push(directHelp(spec, path));
  }
  return {
    name: spec.name,
    binPath: path.join(' '),
    path,
    about: spec.about,
    options: optionsFor(spec),
    subcommands,
  };
}

/** Full completion tree rooted at the real command. */
export const COMPLETION_TREE: CompletionNode = realNode(ROOT_COMMAND, []);

/** Flatten all nodes depth-first, root first. */
export function flattenTree(root: CompletionNode): CompletionNode[] {
  const nodes: CompletionNode[] = [];
  const visit = (node: CompletionNode): void => {
    nodes.push(node);
    for (const child of node.subcommands) visit(child);
  };
  visit(root);
  return nodes;
}

/** Index by `path.join('__subcmd__')` for path-based generators. */
export function indexByPath(
  root: CompletionNode,
): Map<string, CompletionNode> {
  const map = new Map<string, CompletionNode>();
  for (const node of flattenTree(root)) {
    map.set(node.path.join('__subcmd__'), node);
  }
  return map;
}

/** Find a node by human path, e.g. `clashtui profile update`. */
export function findByBinPath(
  root: CompletionNode,
  binPath: string,
): CompletionNode | undefined {
  const path = binPath.split(' ').join('__subcmd__');
  return indexByPath(root).get(path);
}
