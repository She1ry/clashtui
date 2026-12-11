/**
 * Help, usage and error rendering compatible with clap 4.5.
 *
 * The Rust binary is built without clap's `wrap_help` feature, so text is
 * never wrapped; only the "next line" layout decision and the fixed column
 * widths have to be reproduced. Section and alignment rules are ported from
 * `clap_builder::output::help_template`.
 */

import {
  HELP_SUBCOMMAND_ABOUT,
  commandHasLongHelp,
  optionLeft,
  optionLabel,
  positionalUsage,
} from './model.js';
import type { CommandSpec, OptionSpec, PositionalSpec } from './model.js';

/** clap's fallback terminal width when it cannot detect one. */
const TERM_WIDTH = 100;
const TAB = '  ';
const NEXT_LINE_INDENT = '        ';
const NEXT_LINE_PADDING = TAB.length + NEXT_LINE_INDENT.length;

interface HelpRow {
  readonly left: string;
  readonly help: string;
  readonly possible: readonly { readonly name: string; readonly help?: string }[];
}

function inlinePossibleValues(
  values: readonly { readonly name: string }[],
): string {
  return `[possible values: ${values.map((value) => value.name).join(', ')}]`;
}

function hasPossibleValueHelp(row: HelpRow): boolean {
  return row.possible.some((value) => value.help !== undefined);
}

/** clap's `will_args_wrap` / `subcommand_next_line_help` heuristic. */
function needsNextLine(row: HelpRow, longest: number): boolean {
  const spec = row.possible.length === 0 ? '' : inlinePossibleValues(row.possible);
  const width = row.help.length + spec.length;
  const taken = longest + TAB.length * 2;
  return (
    TERM_WIDTH >= taken &&
    taken / TERM_WIDTH > 0.4 &&
    width > TERM_WIDTH - taken
  );
}

function renderRows(
  rows: readonly HelpRow[],
  options: { readonly useLong: boolean; readonly blankLines: boolean },
): string {
  let longest = 2;
  for (const row of rows) longest = Math.max(longest, row.left.length);
  const nextLine =
    options.useLong || rows.some((row) => needsNextLine(row, longest));

  let out = '';
  rows.forEach((row, index) => {
    if (index > 0) {
      out += '\n';
      if (nextLine && options.useLong && options.blankLines) out += '\n';
    }
    out += renderRow(row, nextLine, options.useLong, longest);
  });
  return out;
}

function renderRow(
  row: HelpRow,
  nextLine: boolean,
  useLong: boolean,
  longest: number,
): string {
  let out = TAB + row.left;

  if (!nextLine) {
    out += ' '.repeat(longest + TAB.length - row.left.length) + row.help;
    if (row.possible.length > 0) {
      out += ` ${inlinePossibleValues(row.possible)}`;
    }
    return out;
  }

  out += `\n${TAB}${NEXT_LINE_INDENT}${row.help}`;

  if (row.possible.length > 0 && useLong && hasPossibleValueHelp(row)) {
    const longestValue = Math.max(
      ...row.possible.map((value) => value.name.length),
    );
    out += `\n\n${' '.repeat(NEXT_LINE_PADDING)}Possible values:`;
    for (const value of row.possible) {
      out += `\n${' '.repeat(NEXT_LINE_PADDING)}- ${value.name}`;
      if (value.help !== undefined) {
        out += `:${' '.repeat(1 + (longestValue - value.name.length))}${value.help}`;
      }
    }
    return out;
  }

  if (row.possible.length > 0 && useLong) {
    // clap renders `Possible values` from spec_vals on their own line in long
    // help; the blank separator line carries the trailing indent.
    out += `\n${' '.repeat(NEXT_LINE_PADDING)}\n${' '.repeat(NEXT_LINE_PADDING)}${inlinePossibleValues(row.possible)}`;
  } else if (row.possible.length > 0) {
    out += ` ${inlinePossibleValues(row.possible)}`;
  }

  return out;
}

function helpFlagHelp(command: CommandSpec, useLong: boolean): string {
  if (!commandHasLongHelp(command)) return 'Print help';
  return useLong
    ? "Print help (see a summary with '-h')"
    : "Print help (see more with '--help')";
}

function optionRows(command: CommandSpec, useLong: boolean): HelpRow[] {
  const rows: HelpRow[] = command.options.map((option) => ({
    left: optionLeft(option),
    help: option.help,
    possible: option.possible ?? [],
  }));
  if (command.hasHelpFlag) {
    rows.push({
      left: '-h, --help',
      help: helpFlagHelp(command, useLong),
      possible: [],
    });
  }
  if (command.hasVersionFlag) {
    rows.push({
      left: '-V, --version',
      help: 'Print version',
      possible: [],
    });
  }
  return rows;
}

function subcommandRows(command: CommandSpec): HelpRow[] {
  const rows: HelpRow[] = command.subcommands.map((sub) => ({
    left: sub.name,
    help: sub.about,
    possible: [],
  }));
  if (command.subcommands.length > 0) {
    rows.push({
      left: 'help',
      help: HELP_SUBCOMMAND_ABOUT,
      possible: [],
    });
  }
  return rows;
}

function positionalRows(
  positionals: readonly PositionalSpec[],
): HelpRow[] {
  return positionals.map((positional) => ({
    left: positionalUsage(positional),
    help: positional.help,
    possible: [],
  }));
}

/** Plain usage line (without the `Usage: ` prefix), e.g. for help text. */
export function renderUsage(command: CommandSpec): string {
  const parts = [command.binPath];
  if (command.options.length > 0) parts.push('[OPTIONS]');
  for (const positional of command.positionals) {
    parts.push(positionalUsage(positional));
  }
  if (command.subcommands.length > 0) {
    parts.push(command.requiredSubcommand ? '<COMMAND>' : '[COMMAND]');
  }
  return parts.join(' ');
}

/**
 * Smart usage used by parse errors: required arguments first, then arguments
 * already parsed, then the positional/subcommand placeholders.
 */
export function renderSmartUsage(
  command: CommandSpec,
  requiredLabels: readonly string[],
  usedLabels: readonly string[],
): string {
  const parts = [command.binPath, ...requiredLabels, ...usedLabels];
  for (const positional of command.positionals) {
    parts.push(positionalUsage(positional));
  }
  // clap's smart usage only appends the subcommand placeholder when the
  // subcommand is required; an optional subcommand is not suggested back.
  if (command.subcommands.length > 0 && command.requiredSubcommand) {
    parts.push('<COMMAND>');
  }
  return parts.join(' ');
}

/** Render a command's help; `useLongForm` is what `--help`/`help` request. */
export function renderHelp(command: CommandSpec, useLongForm: boolean): string {
  const useLong = useLongForm && commandHasLongHelp(command);
  const about =
    useLong && command.longAbout !== undefined
      ? command.longAbout
      : command.about;

  const blocks: string[] = [];
  if (command.subcommands.length > 0) {
    blocks.push(
      `Commands:\n${renderRows(subcommandRows(command), {
        useLong: false,
        blankLines: false,
      })}`,
    );
  }
  if (command.positionals.length > 0) {
    blocks.push(
      `Arguments:\n${renderRows(positionalRows(command.positionals), {
        useLong,
        blankLines: false,
      })}`,
    );
  }
  const options = optionRows(command, useLong);
  if (options.length > 0) {
    blocks.push(
      `Options:\n${renderRows(options, { useLong, blankLines: true })}`,
    );
  }

  let out = `${about}\n\nUsage: ${renderUsage(command)}\n\n${blocks.join('\n\n')}`;
  if (command.afterHelp !== undefined) out += `\n\n${command.afterHelp}`;
  return `${out.trimEnd()}\n`;
}

/** Usage label for an option in a smart usage line. */
export function usageLabel(option: OptionSpec): string {
  return optionLabel(option);
}
