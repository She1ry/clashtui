/**
 * Declarative model of the clashtui command line.
 *
 * The model is the single source of truth for argument parsing, help and
 * usage rendering, the read-only command matrix, and (in a later migration
 * task) shell-completion generation. It mirrors the Rust `clap` derive in
 * `src/cli.rs`; every string below is copied from that source so the port's
 * observable output can be diffed byte-for-byte against
 * `tests/baseline/cli/`.
 *
 * Ordering matters: clap derives `display_order` from declaration order, and
 * its help renderer emits subcommands and options in that order.
 */

/** One accepted value of a value-enum option, with its help text. */
export interface PossibleValue {
  readonly name: string;
  readonly help?: string;
}

/** One option (flag or value-taking argument) of a command. */
export interface OptionSpec {
  /** Long name without the leading `--`. */
  readonly long: string;
  /** Single-character short name without the leading `-`. */
  readonly short?: string;
  /** Value placeholder, e.g. `NAME`; presence means the option takes a value. */
  readonly valueName?: string;
  /** `num_args = 0..=1`: the value may be omitted when `requireEquals` is set. */
  readonly optionalValue?: boolean;
  /** `require_equals = true`: `--opt=value`, never `--opt value`. */
  readonly requireEquals?: boolean;
  /** `ArgAction::Count`: repeatable flag that counts occurrences. */
  readonly count?: boolean;
  /** Value-enum choices, rendered as `[possible values: ...]`. */
  readonly possible?: readonly PossibleValue[];
  /** One-line help text (clap's `help`). */
  readonly help: string;
  /** Long name of an option this one requires (clap's `requires`). */
  readonly requires?: string;
  /** clap `ValueHint` subset used by completion generators. */
  readonly valueHint?: 'anyPath' | 'filePath' | 'dirPath' | 'other';
}

/** Positional argument; only the synthetic `help` command has one. */
export interface PositionalSpec {
  readonly name: string;
  readonly required: boolean;
  readonly variadic: boolean;
  readonly help: string;
}

/** A fully built command node. */
export interface CommandSpec {
  readonly name: string;
  /** Space-separated invocation prefix, e.g. `clashtui profile list`. */
  readonly binPath: string;
  /** Short about text (clap's `about`). */
  readonly about: string;
  /** Long about text shown by `--help` when the command has long help. */
  readonly longAbout?: string;
  /** Footer printed after the option sections (top-level only). */
  readonly afterHelp?: string;
  readonly options: readonly OptionSpec[];
  readonly subcommands: readonly CommandSpec[];
  /** `subcommand_required = true`. */
  readonly requiredSubcommand: boolean;
  readonly positionals: readonly PositionalSpec[];
  /** clap's built-in `-h, --help`; disabled for the synthetic help command. */
  readonly hasHelpFlag: boolean;
  /** clap's built-in `-V, --version`; top level only. */
  readonly hasVersionFlag: boolean;
  /** Stable action identifier used by the dispatcher. */
  readonly action: string;
}

interface CommandInput {
  readonly name: string;
  readonly about: string;
  readonly longAbout?: string;
  readonly afterHelp?: string;
  readonly options?: readonly OptionSpec[];
  readonly subcommands?: readonly CommandInput[];
  readonly requiredSubcommand?: boolean;
  readonly positionals?: readonly PositionalSpec[];
  readonly hasHelpFlag?: boolean;
  readonly hasVersionFlag?: boolean;
  readonly action: string;
}

function build(input: CommandInput, parentBinPath: string | null): CommandSpec {
  const base = {
    name: input.name,
    binPath:
      parentBinPath === null ? input.name : `${parentBinPath} ${input.name}`,
    about: input.about,
    options: input.options ?? [],
    requiredSubcommand: input.requiredSubcommand ?? false,
    positionals: input.positionals ?? [],
    hasHelpFlag: input.hasHelpFlag ?? true,
    hasVersionFlag: input.hasVersionFlag ?? false,
    action: input.action,
    ...(input.longAbout === undefined ? {} : { longAbout: input.longAbout }),
    ...(input.afterHelp === undefined ? {} : { afterHelp: input.afterHelp }),
  };
  const subcommands = (input.subcommands ?? []).map((sub) =>
    build(sub, base.binPath),
  );
  return { ...base, subcommands };
}

/** About text of clap's auto-generated `help` subcommand. */
export const HELP_SUBCOMMAND_ABOUT =
  'Print this message or the help of the given subcommand(s)';

/** Positional of the synthetic help command. */
export const HELP_COMMAND_POSITIONAL: PositionalSpec = {
  name: 'COMMAND',
  required: false,
  variadic: true,
  help: 'Print help for the subcommand(s)',
};

const SHELLS: readonly PossibleValue[] = [
  { name: 'bash' },
  { name: 'elvish' },
  { name: 'fish' },
  { name: 'powershell' },
  { name: 'zsh' },
];

const JSON_OPTION = {
  long: 'json',
  help: 'print one schema-v1 JSON envelope',
} as const;
const NO_WAIT_OPTION = {
  long: 'no-wait',
  help: 'return after the operation is accepted; query it later',
} as const;
const PROFILE_OPTION = {
  long: 'profile',
  valueName: 'PROFILE',
  help: 'target profile ID instead of the active profile',
} as const;
const NAME_OPTION = {
  long: 'name',
  short: 'n',
  valueName: 'NAME',
  help: 'profile name',
} as const;

const V2_COMMANDS: CommandInput[] = [
  {
    name: 'status',
    about: 'daemon, core, scheduler and active-profile status',
    action: 'v2.status',
    options: [JSON_OPTION],
  },
  {
    name: 'doctor',
    about: 'read-only diagnostics; --network is the only public check',
    action: 'v2.doctor',
    options: [
      JSON_OPTION,
      { long: 'network', help: 'explicitly allow the exit-IP network check' },
    ],
  },
  {
    name: 'ip',
    about: 'check the exit IP through the explicit proxy',
    action: 'v2.ip',
    options: [JSON_OPTION, { long: 'direct', help: 'also compare a direct result' }],
  },
  {
    name: 'daemon',
    about: 'manage the resident manager process',
    requiredSubcommand: true,
    action: 'v2.daemon',
    subcommands: [
      { name: 'start', about: 'start the manager', action: 'v2.daemon.start', options: [JSON_OPTION] },
      { name: 'stop', about: 'stop the manager only, never the core', action: 'v2.daemon.stop', options: [JSON_OPTION] },
      { name: 'status', about: 'show manager status', action: 'v2.daemon.status', options: [JSON_OPTION] },
    ],
  },
  {
    name: 'schedule',
    about: 'per-profile refresh schedule',
    requiredSubcommand: true,
    action: 'v2.schedule',
    options: [PROFILE_OPTION, JSON_OPTION],
    subcommands: [
      { name: 'show', about: 'show the schedule', action: 'v2.schedule.show' },
      { name: 'set', about: 'enable and set the interval', action: 'v2.schedule.set', options: [{ long: 'interval', valueName: 'SECONDS', help: '300..604800 seconds' }] },
      { name: 'disable', about: 'disable the schedule and pending retry', action: 'v2.schedule.disable' },
    ],
  },
  {
    name: 'settings',
    about: 'sparse personal settings',
    requiredSubcommand: true,
    action: 'v2.settings',
    options: [PROFILE_OPTION, JSON_OPTION],
    subcommands: [
      { name: 'show', about: 'show saved settings', action: 'v2.settings.show' },
      { name: 'set', about: 'save an explicit field', action: 'v2.settings.set', options: [{ long: 'key', valueName: 'KEY', help: 'setting name' }, { long: 'value', valueName: 'VALUE', help: 'JSON/YAML value; null restores follow' }] },
      { name: 'reset', about: 'delete fields so they follow the profile', action: 'v2.settings.reset', options: [{ long: 'key', valueName: 'KEY', help: 'setting name to delete' }] },
    ],
  },
  {
    name: 'override',
    about: 'plain override, mixin and script bindings',
    requiredSubcommand: true,
    action: 'v2.override',
    options: [PROFILE_OPTION, JSON_OPTION],
    subcommands: [
      { name: 'list', about: 'list managed versions and the active binding', action: 'v2.override.list' },
      { name: 'import', about: 'import a managed asset', action: 'v2.override.import', options: [{ long: 'kind', valueName: 'KIND', possible: [{ name: 'plain' }, { name: 'mixin' }, { name: 'script' }], help: 'asset kind' }, { long: 'file', valueName: 'FILE', valueHint: 'filePath', help: 'local asset file' }, { long: 'follow', help: 'also re-read this file before every generation of the profile' }] },
      { name: 'follow', about: 're-read the recorded source before every generation', action: 'v2.override.follow', options: [{ long: 'file', valueName: 'FILE', valueHint: 'filePath', help: 'source path (defaults to the recorded import origin)' }] },
      { name: 'unfollow', about: 'stop re-reading the source; keep the bound copy', action: 'v2.override.unfollow' },
      { name: 'use', about: 'bind an imported version', action: 'v2.override.use', options: [{ long: 'asset', valueName: 'DIGEST', help: 'managed asset digest' }] },
      { name: 'disable', about: 'disable the binding without deleting assets', action: 'v2.override.disable' },
      { name: 'preview', about: 'build and validate without writing business state', action: 'v2.override.preview', options: [{ long: 'run-script', help: 'explicitly allow executing a trusted script' }] },
    ],
  },
  {
    name: 'proxy',
    about: 'list, test and explicitly select nodes',
    requiredSubcommand: true,
    action: 'v2.proxy',
    options: [JSON_OPTION],
    subcommands: [
      { name: 'list', about: 'list groups and nodes', action: 'v2.proxy.list' },
      { name: 'test', about: 'bounded latency test; never selects', action: 'v2.proxy.test', options: [{ long: 'group', valueName: 'GROUP', help: 'group to test' }, NO_WAIT_OPTION] },
      { name: 'select', about: 'explicitly select a node', action: 'v2.proxy.select', options: [{ long: 'group', valueName: 'GROUP', help: 'manual group' }, { long: 'node', valueName: 'NODE', help: 'member node' }] },
    ],
  },
  {
    name: 'operations',
    about: 'query and wait for accepted operations',
    requiredSubcommand: true,
    action: 'v2.operations',
    options: [JSON_OPTION],
    subcommands: [
      { name: 'list', about: 'list recent operations', action: 'v2.operations.list', options: [{ long: 'limit', valueName: 'N', help: 'maximum records' }] },
      { name: 'show', about: 'show one operation', action: 'v2.operations.show', options: [{ long: 'id', valueName: 'ID', help: 'operation ID' }] },
      { name: 'wait', about: 'wait for an operation result', action: 'v2.operations.wait', options: [{ long: 'id', valueName: 'ID', help: 'operation ID' }] },
      { name: 'cancel', about: 'request cancellation', action: 'v2.operations.cancel', options: [{ long: 'id', valueName: 'ID', help: 'operation ID' }] },
    ],
  },
  {
    name: 'core',
    about: 'manual core status, install, update and rollback',
    requiredSubcommand: true,
    action: 'v2.core',
    options: [JSON_OPTION],
    subcommands: [
      { name: 'status', about: 'show the installed core version/channel', action: 'v2.core.status' },
      { name: 'install', about: 'install a verified official core', action: 'v2.core.install', options: [{ long: 'channel', valueName: 'CHANNEL', possible: [{ name: 'stable' }, { name: 'alpha' }], help: 'release channel' }] },
      { name: 'update', about: 'update within the saved channel', action: 'v2.core.update' },
      { name: 'rollback', about: 'roll back to the recorded previous core', action: 'v2.core.rollback' },
    ],
  },
];

const PROFILE_COMMAND: CommandInput = {
  name: 'profile',
  about: 'profile related',
  requiredSubcommand: true,
  action: 'profile',
  subcommands: [
    {
      name: 'list',
      about: 'list the profiles of the managed instance',
      action: 'profile.list',
      options: [
        { long: 'json', help: 'print one schema-v1 JSON envelope (v2 instance)' },
      ],
    },
    { name: 'show', about: 'show one profile (v2)', action: 'v2.profile.show', options: [NAME_OPTION, JSON_OPTION] },
    { name: 'use', about: 'switch to a saved profile generation (v2)', action: 'v2.profile.use', options: [NAME_OPTION, JSON_OPTION] },
    { name: 'add', about: 'add a URL or local profile (v2)', action: 'v2.profile.add', options: [NAME_OPTION, { long: 'url', valueName: 'URL', help: 'remote subscription URL' }, { long: 'file', valueName: 'FILE', valueHint: 'filePath', help: 'local Mihomo YAML file' }, JSON_OPTION] },
    { name: 'remove', about: 'remove an inactive profile (v2)', action: 'v2.profile.remove', options: [NAME_OPTION, JSON_OPTION] },
    { name: 'refresh', about: 'refresh an existing profile (v2)', action: 'v2.profile.refresh', options: [NAME_OPTION, JSON_OPTION, NO_WAIT_OPTION] },
  ],
};

const SERVICE_COMMAND: CommandInput = {
  name: 'service',
  about: 'service related',
  requiredSubcommand: true,
  action: 'service',
  subcommands: [
    { name: 'start', about: 'start the independent core service (v2)', action: 'v2.service.start' },
    { name: 'run', about: 'run manager and core in the foreground for an external startup entry', action: 'v2.service.run' },
    { name: 'status', about: 'show the core service state (v2)', action: 'v2.service.status', options: [JSON_OPTION] },
    { name: 'install', about: 'register the independent core unit (v2)', action: 'v2.service.install', options: [JSON_OPTION] },
    { name: 'remove', about: 'unregister the core unit, keeping data (v2)', action: 'v2.service.remove', options: [JSON_OPTION] },
  ],
};

const MODE_COMMAND: CommandInput = {
  name: 'mode',
  about: 'set proxy mode, leave empty to get current mode',
  action: 'mode.query',
  options: [JSON_OPTION],
  subcommands: [
    { name: 'rule', about: 'rule', action: 'mode.rule' },
    { name: 'direct', about: 'direct', action: 'mode.direct' },
    { name: 'global', about: 'global', action: 'mode.global' },
  ],
};

const ROOT_INPUT: CommandInput = {
  name: 'clashtui',
  about: 'A Mihomo TUI and management client',
  longAbout:
    'Mihomo (Clash.Meta) TUI Client\n\nA tool for mihomo, also support other Clash API',
  afterHelp:
    'For questions or suggestions, visit https://github.com/She1ry/clashtui/issues',
  hasVersionFlag: true,
  action: 'tui',
  options: [
    {
      long: 'generate-shell-completion',
      valueName: 'GENERATE_SHELL_COMPLETION',
      optionalValue: true,
      requireEquals: true,
      possible: SHELLS,
      help: 'generate shell completion',
    },
    {
      long: 'verbose',
      short: 'v',
      count: true,
      help: 'increase log level, default is Warning',
    },
    {
      long: 'instance',
      valueName: 'DIR',
      requireEquals: true,
      valueHint: 'dirPath',
      help: 'v2 instance root (or set CLASHTUI_INSTANCE); never initializes legacy files',
    },
  ],
  subcommands: [
    PROFILE_COMMAND,
    SERVICE_COMMAND,
    MODE_COMMAND,
    ...V2_COMMANDS,
  ],
};

/** Root of the command tree. */
export const ROOT_COMMAND: CommandSpec = build(ROOT_INPUT, null);

/** Whether an option consumes a value. */
export function optionTakesValue(option: OptionSpec): boolean {
  return option.valueName !== undefined;
}

/** Whether an option's value may be omitted (`num_args = 0..=1`). */
export function optionValueIsOptional(
  option: OptionSpec,
): option is OptionSpec & { valueName: string } {
  return option.valueName !== undefined && option.optionalValue === true;
}

/** Find an option by its long name. */
export function findOption(
  command: CommandSpec,
  long: string,
): OptionSpec | undefined {
  return command.options.find((option) => option.long === long);
}

/** Find an option by its short name. */
export function findOptionByShort(
  command: CommandSpec,
  short: string,
): OptionSpec | undefined {
  return command.options.find((option) => option.short === short);
}

/** Names accepted directly below `command`, including the help subcommand. */
export function subcommandNames(command: CommandSpec): string[] {
  const names = command.subcommands.map((sub) => sub.name);
  if (command.subcommands.length > 0) names.push('help');
  return names;
}

/** Build the synthetic `help` subcommand for a command tree node. */
export function helpCommand(parent: CommandSpec): CommandSpec {
  return build(
    {
      name: 'help',
      about: HELP_SUBCOMMAND_ABOUT,
      positionals: [HELP_COMMAND_POSITIONAL],
      hasHelpFlag: false,
      action: 'help',
    },
    parent.binPath,
  );
}

/**
 * Whether clap would consider this command to have long help content.
 *
 * Mirrors `Command::long_help_exists_`: a long about, or any possible value
 * with per-value help. None of the Rust arguments declare `long_help`.
 */
export function commandHasLongHelp(command: CommandSpec): boolean {
  if (command.longAbout !== undefined) return true;
  return command.options.some((option) =>
    (option.possible ?? []).some((value) => value.help !== undefined),
  );
}

/** Value placeholder for usage/error lines, e.g. `--name <NAME>`. */
export function optionLabel(option: OptionSpec): string {
  if (option.valueName !== undefined) {
    const value = `<${option.valueName}>`;
    if (option.requireEquals) {
      return `--${option.long}${option.optionalValue ? `[=${value}]` : `=${value}`}`;
    }
    return `--${option.long}${option.optionalValue ? `[${value}]` : ` ${value}`}`;
  }
  return option.count === true ? `--${option.long}...` : `--${option.long}`;
}

/** Left-hand column of an option in help output, e.g. `-n, --name <NAME>`. */
export function optionLeft(option: OptionSpec): string {
  const label = optionLabel(option);
  return option.short === undefined ? `    ${label}` : `-${option.short}, ${label}`;
}

/** Usage form of a positional, e.g. `[COMMAND]...`. */
export function positionalUsage(positional: PositionalSpec): string {
  const base = positional.required
    ? `<${positional.name}>`
    : `[${positional.name}]`;
  return positional.variadic ? `${base}...` : base;
}
