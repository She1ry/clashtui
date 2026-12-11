/**
 * clap-compatible argument parsing.
 *
 * `node:util.parseArgs` is not a good fit for clap's CLI: this project needs
 * `require_equals`, count flags, an auto `help` subcommand, sequential
 * short-circuiting of `--help`/`--version`, and clap's exact diagnostics.
 * The tokenizer below therefore implements the small, well-defined subset of
 * clap 4.5 semantics the Rust CLI actually uses, and the model in `model.ts`
 * is the single source of truth for the command tree.
 */

import { renderHelp, renderSmartUsage, renderUsage, usageLabel } from './help.js';
import {
  ROOT_COMMAND,
  findOption,
  findOptionByShort,
  helpCommand,
  optionLabel,
  optionTakesValue,
  subcommandNames,
} from './model.js';
import type { CommandSpec, OptionSpec } from './model.js';
import { bestMatch, didYouMean } from './suggest.js';

/** Parsed value of one option occurrence. */
export type OptionValue = true | string | number | null;

/** Options parsed at one command level. */
export interface ParsedLevel {
  readonly command: CommandSpec;
  readonly values: ReadonlyMap<string, OptionValue>;
  /** Options in first-use order, used to build clap's smart usage lines. */
  readonly used: readonly OptionSpec[];
}

/** A fully parsed invocation, from the root command down to the deepest node. */
export interface Invocation {
  readonly command: CommandSpec;
  readonly levels: readonly ParsedLevel[];
}

/** Result of parsing before any command action runs. */
export type ParseOutcome =
  | { readonly kind: 'command'; readonly invocation: Invocation }
  | { readonly kind: 'help'; readonly command: CommandSpec; readonly longForm: boolean }
  | { readonly kind: 'version'; readonly longForm: boolean };

/** A parse failure carrying the exact text clap would write to stderr. */
export class UsageError extends Error {
  readonly rendered: string;

  constructor(rendered: string) {
    super('invalid command line');
    this.name = 'UsageError';
    this.rendered = rendered;
  }
}

interface LevelOutcomeEnd {
  readonly kind: 'end';
}
interface LevelOutcomeSubcommand {
  readonly kind: 'subcommand';
  readonly command: CommandSpec;
  readonly rest: readonly string[];
}
interface LevelOutcomeHelp {
  readonly kind: 'help';
  readonly command: CommandSpec;
  readonly longForm: boolean;
}
interface LevelOutcomeVersion {
  readonly kind: 'version';
  readonly longForm: boolean;
}
type LevelOutcome =
  | LevelOutcomeEnd
  | LevelOutcomeSubcommand
  | LevelOutcomeHelp
  | LevelOutcomeVersion;

function errorText(
  message: string,
  context: {
    readonly values?: readonly string[];
    readonly tip?: string;
    readonly usage?: string;
  } = {},
): string {
  let out = `error: ${message}`;
  if (context.values !== undefined && context.values.length > 0) {
    out += `\n  [possible values: ${context.values.join(', ')}]`;
  }
  if (context.tip !== undefined) out += `\n\n  tip: ${context.tip}`;
  if (context.usage !== undefined) out += `\n\nUsage: ${context.usage}`;
  return `${out}\n\nFor more information, try '--help'.\n`;
}

function possibleNames(option: OptionSpec): string[] {
  return (option.possible ?? []).map((value) => value.name);
}

class LevelParser {
  private index = 0;
  private afterDoubleDash = false;
  private readonly values = new Map<string, OptionValue>();
  private readonly used: OptionSpec[] = [];

  constructor(
    private readonly command: CommandSpec,
    private readonly tokens: readonly string[],
  ) {}

  parse(): LevelOutcome {
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index]!;

      if (!this.afterDoubleDash) {
        if (token === '--') {
          this.afterDoubleDash = true;
          this.index += 1;
          continue;
        }
        if (token.startsWith('--')) {
          const outcome = this.parseLong(token);
          if (outcome !== null) return outcome;
          continue;
        }
        if (token.length > 1 && token.startsWith('-')) {
          const outcome = this.parseShort(token);
          if (outcome !== null) return outcome;
          continue;
        }
      }

      // Positional token: a subcommand name, or an unexpected argument.
      const rest = this.tokens.slice(this.index + 1);
      if (this.command.subcommands.length > 0) {
        return this.resolveSubcommand(token, rest);
      }
      throw new UsageError(this.unexpectedPositional(token));
    }

    this.validateRequires();
    if (this.command.requiredSubcommand) {
      // clap turns a missing required subcommand into the command's help on
      // stderr with exit status 2.
      throw new UsageError(renderHelp(this.command, false));
    }
    return { kind: 'end' };
  }

  finish(): ParsedLevel {
    return {
      command: this.command,
      values: new Map(this.values),
      used: [...this.used],
    };
  }

  private resolveSubcommand(
    token: string,
    rest: readonly string[],
  ): LevelOutcome {
    if (token === 'help') {
      return {
        kind: 'help',
        ...resolveHelpTarget(this.command, rest),
      };
    }
    const subcommand = this.command.subcommands.find(
      (sub) => sub.name === token,
    );
    if (subcommand === undefined) {
      throw new UsageError(this.unrecognizedSubcommand(token));
    }
    return { kind: 'subcommand', command: subcommand, rest };
  }

  private parseLong(token: string): LevelOutcome | null {
    this.index += 1;
    const body = token.slice(2);
    const equals = body.indexOf('=');
    const name = equals === -1 ? body : body.slice(0, equals);
    const inline = equals === -1 ? undefined : body.slice(equals + 1);

    if (name === 'help' && this.command.hasHelpFlag) {
      if (inline !== undefined) {
        throw new UsageError(this.flagValueError('--help', inline));
      }
      return { kind: 'help', command: this.command, longForm: true };
    }
    if (name === 'version' && this.command.hasVersionFlag) {
      if (inline !== undefined) {
        throw new UsageError(this.flagValueError('--version', inline));
      }
      return { kind: 'version', longForm: true };
    }

    const option = findOption(this.command, name);
    if (option === undefined) {
      throw new UsageError(this.unexpectedLong(name));
    }

    if (!optionTakesValue(option)) {
      if (inline !== undefined) {
        throw new UsageError(this.unexpectedValue(option, inline));
      }
      if (option.count === true) {
        const current = this.values.get(option.long);
        this.values.set(
          option.long,
          (typeof current === 'number' ? current : 0) + 1,
        );
        this.recordUsed(option);
        return null;
      }
      if (this.values.has(option.long)) {
        throw new UsageError(this.duplicateOption(option));
      }
      this.values.set(option.long, true);
      this.recordUsed(option);
      return null;
    }

    let value: string;
    if (option.requireEquals === true) {
      if (inline === undefined) {
        if (option.optionalValue === true) {
          // `--generate-shell-completion` with no value: detect the shell.
          if (this.values.has(option.long)) {
            throw new UsageError(this.duplicateOption(option));
          }
          this.values.set(option.long, null);
          this.recordUsed(option);
          return null;
        }
        throw new UsageError(this.noEquals(option));
      }
      value = inline;
    } else if (inline !== undefined) {
      value = inline;
    } else {
      value = this.valueFromNextToken(option);
    }

    this.assignValue(option, value);
    return null;
  }

  private parseShort(token: string): LevelOutcome | null {
    this.index += 1;
    const chars = token.slice(1);

    for (let offset = 0; offset < chars.length; offset += 1) {
      const short = chars[offset]!;

      if (short === 'h' && this.command.hasHelpFlag) {
        return { kind: 'help', command: this.command, longForm: false };
      }
      if (short === 'V' && this.command.hasVersionFlag) {
        return { kind: 'version', longForm: false };
      }

      const option = findOptionByShort(this.command, short);
      if (option === undefined) {
        throw new UsageError(this.unexpectedShort(short));
      }

      if (!optionTakesValue(option)) {
        if (option.count === true) {
          const current = this.values.get(option.long);
          this.values.set(
            option.long,
            (typeof current === 'number' ? current : 0) + 1,
          );
          this.recordUsed(option);
          continue;
        }
        if (this.values.has(option.long)) {
          throw new UsageError(this.duplicateOption(option));
        }
        this.values.set(option.long, true);
        this.recordUsed(option);
        continue;
      }

      let rest = chars.slice(offset + 1);
      let value: string;
      if (rest.length > 0) {
        if (rest.startsWith('=')) rest = rest.slice(1);
        value = rest;
      } else {
        value = this.valueFromNextToken(option);
      }
      this.assignValue(option, value);
      return null; // the rest of the cluster was the value
    }

    return null;
  }

  private assignValue(option: OptionSpec, value: string): void {
    const possible = possibleNames(option);
    if (possible.length > 0) {
      if (value === '') {
        throw new UsageError(
          errorText(
            `a value is required for '${optionLabel(option)}' but none was supplied`,
            { values: possible },
          ),
        );
      }
      if (!possible.includes(value)) {
        const suggestion = bestMatch(value, possible);
        throw new UsageError(
          errorText(
            `invalid value '${value}' for '${optionLabel(option)}'`,
            suggestion === undefined
              ? { values: possible }
              : {
                  values: possible,
                  tip: `a similar value exists: '${suggestion}'`,
                },
          ),
        );
      }
    }

    if (this.values.has(option.long)) {
      throw new UsageError(this.duplicateOption(option));
    }
    this.values.set(option.long, value);
    this.recordUsed(option);
  }

  private valueFromNextToken(option: OptionSpec): string {
    const next = this.tokens[this.index];
    if (next === undefined || next === '--') {
      throw new UsageError(this.missingValue(option));
    }
    if (next.startsWith('-') && next !== '-') {
      if (this.isKnownOptionToken(next)) {
        throw new UsageError(this.missingValue(option));
      }
      throw new UsageError(this.unexpected(next));
    }
    this.index += 1;
    return next;
  }

  private isKnownOptionToken(token: string): boolean {
    if (token.startsWith('--')) {
      const body = token.slice(2);
      const equals = body.indexOf('=');
      const name = equals === -1 ? body : body.slice(0, equals);
      if (name === 'help' && this.command.hasHelpFlag) return true;
      if (name === 'version' && this.command.hasVersionFlag) return true;
      return findOption(this.command, name) !== undefined;
    }
    if (token.length > 1 && token.startsWith('-')) {
      const short = token.charAt(1);
      if (short === 'h' && this.command.hasHelpFlag) return true;
      if (short === 'V' && this.command.hasVersionFlag) return true;
      return findOptionByShort(this.command, short) !== undefined;
    }
    return false;
  }

  private recordUsed(option: OptionSpec): void {
    if (!this.used.includes(option)) this.used.push(option);
  }

  private validateRequires(): void {
    const missing: OptionSpec[] = [];
    for (const option of this.command.options) {
      if (option.requires === undefined) continue;
      if (!this.values.has(option.long)) continue;
      const required = findOption(this.command, option.requires);
      if (required === undefined) continue;
      if (!this.values.has(required.long) && !missing.includes(required)) {
        missing.push(required);
      }
    }
    if (missing.length === 0) return;

    missing.sort(
      (a, b) =>
        this.command.options.indexOf(a) - this.command.options.indexOf(b),
    );
    const requiredLabels = missing.map(usageLabel);
    const usedLabels = this.used
      .filter((option) => !missing.includes(option))
      .map(usageLabel);
    const list = missing.map((option) => `  ${optionLabel(option)}`).join('\n');
    throw new UsageError(
      errorText(
        `the following required arguments were not provided:\n${list}`,
        { usage: renderSmartUsage(this.command, requiredLabels, usedLabels) },
      ),
    );
  }

  private duplicateOption(option: OptionSpec): string {
    return errorText(
      `the argument '${optionLabel(option)}' cannot be used multiple times`,
      { usage: renderUsage(this.command) },
    );
  }

  private missingValue(option: OptionSpec): string {
    const possible = possibleNames(option);
    const message = `a value is required for '${optionLabel(option)}' but none was supplied`;
    return possible.length === 0
      ? errorText(message)
      : errorText(message, { values: possible });
  }

  private noEquals(option: OptionSpec): string {
    return errorText(
      `equal sign is needed when assigning values to '${optionLabel(option)}'`,
      { usage: renderUsage(this.command) },
    );
  }

  private unexpectedValue(option: OptionSpec, value: string): string {
    if (!this.used.includes(option)) this.used.push(option);
    return errorText(
      `unexpected value '${value}' for '${optionLabel(option)}' found; no more were expected`,
      { usage: this.smartUsage([]) },
    );
  }

  /** `--help=x` / `--version=x`: the built-in flags reject a value. */
  private flagValueError(label: string, value: string): string {
    return errorText(
      `unexpected value '${value}' for '${label}' found; no more were expected`,
      {
        usage: renderSmartUsage(this.command, [], [
          ...this.used.map(usageLabel),
          label,
        ]),
      },
    );
  }

  private smartUsage(required: readonly string[]): string {
    if (this.used.length === 0 && required.length === 0) {
      return renderUsage(this.command);
    }
    return renderSmartUsage(
      this.command,
      required,
      this.used.map(usageLabel),
    );
  }

  private longOptionNames(): string[] {
    const names = this.command.options.map((option) => option.long);
    if (this.command.hasHelpFlag) names.push('help');
    if (this.command.hasVersionFlag) names.push('version');
    return names;
  }

  private unexpectedLong(name: string): string {
    const suggestion = bestMatch(name, this.longOptionNames());
    if (suggestion === undefined) {
      return errorText(`unexpected argument '--${name}' found`, {
        usage: this.smartUsage([]),
      });
    }

    const suggested = findOption(this.command, suggestion);
    if (suggested !== undefined) {
      if (!this.used.includes(suggested)) this.used.push(suggested);
    }
    return errorText(`unexpected argument '--${name}' found`, {
      tip: `a similar argument exists: '--${suggestion}'`,
      usage:
        suggested === undefined
          ? renderSmartUsage(this.command, [], [
              ...this.used.map(usageLabel),
              `--${suggestion}`,
            ])
          : this.smartUsage([]),
    });
  }

  private unexpectedShort(short: string): string {
    return errorText(`unexpected argument '-${short}' found`, {
      usage: this.smartUsage([]),
    });
  }

  private unexpected(token: string): string {
    if (token.startsWith('--')) {
      const body = token.slice(2);
      const equals = body.indexOf('=');
      return this.unexpectedLong(equals === -1 ? body : body.slice(0, equals));
    }
    if (token.length > 1 && token.startsWith('-')) {
      return this.unexpectedShort(token.charAt(1));
    }
    return this.unexpectedPositional(token);
  }

  private unexpectedPositional(token: string): string {
    return errorText(`unexpected argument '${token}' found`, {
      usage: this.smartUsage([]),
    });
  }

  private unrecognizedSubcommand(token: string): string {
    const suggestions = didYouMean(token, subcommandNames(this.command));
    let tip: string | undefined;
    if (suggestions.length === 1) {
      tip = `a similar subcommand exists: '${suggestions[0]}'`;
    } else if (suggestions.length > 1) {
      tip = `some similar subcommands exist: ${suggestions
        .map((name) => `'${name}'`)
        .join(', ')}`;
    }
    return errorText(`unrecognized subcommand '${token}'`, {
      usage: renderUsage(this.command),
      ...(tip === undefined ? {} : { tip }),
    });
  }
}

function resolveHelpTarget(
  command: CommandSpec,
  names: readonly string[],
): { command: CommandSpec; longForm: boolean } {
  let current = command;
  for (const name of names) {
    if (current.subcommands.length === 0) {
      throw new UsageError(
        errorText(`unrecognized subcommand '${name}'`, {
          usage: renderUsage(current),
        }),
      );
    }
    if (name === 'help') {
      current = helpCommand(current);
      continue;
    }
    const subcommand = current.subcommands.find((sub) => sub.name === name);
    if (subcommand === undefined) {
      // clap's help-subcommand walker does not run did-you-mean suggestions.
      throw new UsageError(
        errorText(`unrecognized subcommand '${name}'`, {
          usage: renderUsage(current),
        }),
      );
    }
    current = subcommand;
  }
  return { command: current, longForm: true };
}

function drive(
  command: CommandSpec,
  tokens: readonly string[],
  levels: readonly ParsedLevel[],
): ParseOutcome {
  const parser = new LevelParser(command, tokens);
  const outcome = parser.parse();
  const level = parser.finish();
  const nextLevels = [...levels, level];

  switch (outcome.kind) {
    case 'help':
      return {
        kind: 'help',
        command: outcome.command,
        longForm: outcome.longForm,
      };
    case 'version':
      return { kind: 'version', longForm: outcome.longForm };
    case 'end':
      return {
        kind: 'command',
        invocation: { command, levels: nextLevels },
      };
    case 'subcommand':
      return drive(outcome.command, outcome.rest, nextLevels);
  }
}

/** Parse an argv slice (without the executable and script path). */
export function parse(argv: readonly string[]): ParseOutcome {
  return drive(ROOT_COMMAND, argv, []);
}

/** Top-level parsed options (`--config-dir`, verbosity, early exits, ...). */
export function topLevel(invocation: Invocation): ParsedLevel {
  const level = invocation.levels[0];
  if (level === undefined) throw new Error('invocation has no levels');
  return level;
}

/** Deepest parsed command. */
export function leafLevel(invocation: Invocation): ParsedLevel {
  const level = invocation.levels.at(-1);
  if (level === undefined) throw new Error('invocation has no levels');
  return level;
}
