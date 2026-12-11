/** clap_complete 4.6.5 fish generator. */

import type { CompletionNode, CompletionOption } from './tree.js';

function escapeName(name: string): string {
  return name.replace(/-/g, '_');
}

function escapeString(value: string, escapeComma: boolean): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return escapeComma ? escaped.replace(/,/g, '\\,') : escaped;
}

function escapeHelp(help: string): string {
  return escapeString(help.replace(/\n/g, ' '), false);
}

function valueCompletion(option: CompletionOption): string {
  if (!option.takesValue) return '';
  if (option.possible !== undefined) {
    const values = option.possible.map(
      (value) => `${escapeString(value.name, true)}\\t'${escapeHelp(value.help ?? '')}'`,
    );
    return ` -r -f -a "${values.join('\n')}"`;
  }
  switch (option.valueHint) {
    case 'anyPath':
    case 'filePath':
      return ' -r -F';
    case 'dirPath':
      return ' -r -f -a "(__fish_complete_directories)"';
    case 'other':
      return ' -r -f';
    default:
      return ' -r';
  }
}

function argumentLine(
  basic: string,
  option: CompletionOption,
): string {
  let text = basic;
  if (option.short !== undefined) text += ` -s ${option.short}`;
  text += ` -l ${escapeString(option.long, false)}`;
  text += ` -d '${escapeHelp(option.help)}'`;
  text += valueCompletion(option);
  return text;
}

function helpers(root: CompletionNode): string {
  const name = escapeName(root.name);
  const needs = `__fish_${name}_needs_command`;
  const using = `__fish_${name}_using_subcommand`;
  const optspecs = root.options
    .map((option) => {
      let value = ' ';
      if (option.short !== undefined) {
        value += option.short;
        if (option.long !== '') value += '/';
      }
      value += escapeString(option.long, false);
      if (option.takesValue) value += '=';
      return value;
    })
    .join('');

  return `# Print an optspec for argparse to handle cmd's options that are independent of any subcommand.
function __fish_${name}_global_optspecs
\tstring join \\n${optspecs}
end

function ${needs}
\t# Figure out if the current invocation already has a command.
\tset -l cmd (commandline -opc)
\tset -e cmd[1]
\targparse -s (__fish_${name}_global_optspecs) -- $cmd 2>/dev/null
\tor return
\tif set -q argv[1]
\t\t# Also print the command, so this can be used to figure out what it is.
\t\techo $argv[1]
\t\treturn 1
\tend
\treturn 0
end

function ${using}
\tset -l cmd (${needs})
\ttest -z "$cmd"
\tand return 1
\tcontains -- $cmd[1] $argv
end

`;
}

function inner(
  root: CompletionNode,
  parentCommands: string[],
  node: CompletionNode,
  needs: string,
  using: string,
  buffer: string[],
): void {
  let basic = `complete -c ${root.name}`;
  if (parentCommands.length === 0) {
    if (node.subcommands.length > 0) {
      basic += ` -n "${needs}"`;
    }
  } else {
    let condition = using;
    if (parentCommands.length === 1) {
      condition += ` ${parentCommands[0]}`;
      if (node.subcommands.length > 0) {
        condition += '; and not __fish_seen_subcommand_from';
        for (const child of node.subcommands) condition += ` ${child.name}`;
      }
    } else if (parentCommands.length === 2) {
      condition += ` ${parentCommands[0]}; and __fish_seen_subcommand_from ${parentCommands[1]}`;
    } else {
      return;
    }
    basic += ` -n "${condition}"`;
  }

  for (const option of node.options.filter((entry) => entry.takesValue)) {
    buffer.push(`${argumentLine(basic, option)}\n`);
  }
  for (const option of node.options.filter((entry) => !entry.takesValue)) {
    buffer.push(`${argumentLine(basic, option)}\n`);
  }

  basic += ' -f';
  for (const child of node.subcommands) {
    buffer.push(`${basic} -a "${child.name}" -d '${escapeHelp(child.about)}'\n`);
  }

  for (const child of node.subcommands) {
    inner(root, [...parentCommands, child.name], child, needs, using, buffer);
  }
}

export function generateFish(root: CompletionNode): string {
  const name = escapeName(root.name);
  const needs = `__fish_${name}_needs_command`;
  const using = `__fish_${name}_using_subcommand`;
  const lines: string[] = [];
  if (root.subcommands.length > 0) lines.push(helpers(root));
  inner(root, [], root, needs, using, lines);
  return lines.join('');
}
