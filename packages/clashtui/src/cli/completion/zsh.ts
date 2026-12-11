/** clap_complete 4.6.5 zsh generator. */

import { flattenTree } from './tree.js';
import type { CompletionNode, CompletionOption } from './tree.js';

function escapeHelp(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "'\\''")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/:/g, '\\:')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`')
    .replace(/\n/g, ' ');
}

function escapeValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "'\\''")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/:/g, '\\:')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/ /g, '\\ ');
}

function valueCompletion(option: CompletionOption): string {
  if (option.possible !== undefined) {
    if (option.possible.some((value) => value.help !== undefined)) {
      const entries = option.possible.map(
        (value) =>
          `${escapeValue(value.name)}\\:"${escapeHelp(value.help ?? '')}"`,
      );
      return `((${entries.join('\n')}))`;
    }
    return `(${option.possible.map((value) => value.name).join(' ')})`;
  }
  switch (option.valueHint) {
    case 'anyPath':
    case 'filePath':
      return '_files';
    case 'dirPath':
      return '_files -/';
    case 'other':
      return '';
    default:
      return '_default';
  }
}

function writeOpts(node: CompletionNode): string[] {
  const lines: string[] = [];
  for (const option of node.options.filter((entry) => entry.takesValue)) {
    const help = escapeHelp(option.help);
    const multiple = option.count === true ? '*' : '';
    const valueName = option.valueName ?? ' ';
    let value = `:${valueName}:${valueCompletion(option)}`;
    if (option.optionalValue === true) value = `:${value}`;
    if (option.short !== undefined) {
      lines.push(`'${multiple}-${option.short}+[${help}]${value}' \\`);
    }
    lines.push(`'${multiple}--${option.long}=[${help}]${value}' \\`);
  }
  return lines;
}

function writeFlags(node: CompletionNode): string[] {
  const lines: string[] = [];
  for (const option of node.options.filter((entry) => !entry.takesValue)) {
    const help = escapeHelp(option.help);
    const multiple = option.count === true ? '*' : '';
    if (option.short !== undefined) {
      lines.push(`'${multiple}-${option.short}[${help}]' \\`);
    }
    lines.push(`'${multiple}--${option.long}[${help}]' \\`);
  }
  return lines;
}

function getArgsOf(node: CompletionNode): string {
  const segments = ['_arguments "${_arguments_options[@]}" : \\'];
  segments.push(...writeOpts(node));
  segments.push(...writeFlags(node));
  if (node.subcommands.length > 0) {
    const functionName = node.binPath.replace(/ /g, '__subcmd__');
    segments.push(`":: :_${functionName}_commands" \\`);
    segments.push(`"*::: :->${node.name}" \\`);
  }
  segments.push('&& ret=0');
  return segments.join('\n');
}

function getSubcommandsOf(node: CompletionNode): string {
  if (node.subcommands.length === 0) return '';
  const all = node.subcommands.map((child) => {
    const segments = [`(${child.name})`, getArgsOf(child)];
    const children = getSubcommandsOf(child);
    if (children !== '') segments.push(children);
    segments.push(';;');
    return segments.join('\n');
  });
  return `
    case $state in
    (${node.name})
        words=($line[1] "\${words[@]}")
        (( CURRENT += 1 ))
        curcontext="\${curcontext%:*:*}:${node.binPath.replace(/ /g, '-')}-command-$line[1]:"
        case $line[1] in
            ${all.join('\n')}
        esac
    ;;
esac`;
}

function subcommandsOf(node: CompletionNode): string {
  const entries = node.subcommands.map(
    (child) => `'${child.name}:${escapeHelp(child.about)}' \\`,
  );
  if (entries.length === 0) return '';
  return ['', ...entries, '    '].join('\n');
}

function subcommandDetails(root: CompletionNode): string {
  const paths = [root.binPath];
  const descendants = flattenTree(root)
    .slice(1)
    .map((node) => node.binPath)
    .sort();
  for (const path of descendants) {
    if (!paths.includes(path)) paths.push(path);
  }

  const index = new Map(flattenTree(root).map((node) => [node.binPath, node]));
  return paths
    .map((binPath) => {
      const node = index.get(binPath);
      const functionName = binPath.replace(/ /g, '__subcmd__');
      return `(( $+functions[_${functionName}_commands] )) ||
_${functionName}_commands() {
    local commands; commands=(${subcommandsOf(node as CompletionNode)})
    _describe -t commands '${binPath} commands' commands "$@"
}`;
    })
    .join('\n');
}

export function generateZsh(root: CompletionNode): string {
  return `#compdef ${root.name}

autoload -U is-at-least

_${root.name}() {
    typeset -A opt_args
    typeset -a _arguments_options
    local ret=1

    if is-at-least 5.2; then
        _arguments_options=(-s -S -C)
    else
        _arguments_options=(-s -C)
    fi

    local context curcontext="$curcontext" state line
    ${getArgsOf(root)}${getSubcommandsOf(root)}
}

${subcommandDetails(root)}

if [ "$funcstack[1]" = "_${root.name}" ]; then
    _${root.name} "$@"
else
    compdef _${root.name} ${root.name}
fi
`;
}
