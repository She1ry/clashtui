/** clap_complete 4.6.5 bash generator, driven by the command model. */

import { flattenTree } from './tree.js';
import type { CompletionNode, CompletionOption } from './tree.js';

interface SubcommandCase {
  parent: string;
  name: string;
  functionName: string;
}

function allSubcommands(
  node: CompletionNode,
  parentFunction: string,
  out: SubcommandCase[],
): void {
  for (const child of node.subcommands) {
    const functionName = `${parentFunction}__subcmd__${child.name}`;
    out.push({ parent: parentFunction, name: child.name, functionName });
    allSubcommands(child, functionName, out);
  }
}

function functionName(path: string): string {
  return path.replace(/ /g, '__subcmd__');
}

function allOptionsForPath(root: CompletionNode, path: string): string {
  const index = new Map<string, CompletionNode>();
  for (const node of flattenTree(root)) {
    index.set(node.binPath, node);
  }
  const node = index.get(path.split('__subcmd__').join(' '));
  if (node === undefined) return '';

  const parts: string[] = [];
  for (const option of node.options) {
    if (option.short !== undefined) parts.push(`-${option.short}`);
  }
  for (const option of node.options) parts.push(`--${option.long}`);
  for (const child of node.subcommands) parts.push(child.name);
  return parts.join(' ');
}

function valueCompletion(option: CompletionOption): string {
  if (option.possible !== undefined) {
    return `$(compgen -W "${option.possible.map((value) => value.name).join(' ')}" -- "\${cur}")`;
  }
  if (option.valueHint === 'dirPath') return '';
  if (option.valueHint === 'other') return '"${cur}"';
  return '$(compgen -f "${cur}")';
}

function optionBlock(option: CompletionOption, prefix: string): string {
  const lines = [`${prefix})`, `                    COMPREPLY=(${valueCompletion(option)})`];
  lines.push('                    return 0', '                    ;;');
  return lines.join('\n');
}

function optionDetailsForPath(root: CompletionNode, path: string): string {
  const index = new Map<string, CompletionNode>();
  for (const node of flattenTree(root)) index.set(node.binPath, node);
  const node = index.get(path.split('__subcmd__').join(' '));
  if (node === undefined) return '';

  const blocks: string[] = [];
  for (const option of node.options) {
    if (!option.takesValue) continue;
    blocks.push(optionBlock(option, `--${option.long}`));
    if (option.short !== undefined) blocks.push(optionBlock(option, `-${option.short}`));
  }
  return blocks.length === 0 ? '' : `\n                ${blocks.join('\n                ')}`;
}

export function generateBash(root: CompletionNode): string {
  const name = root.name;
  const commandFunction = name.replace(/-/g, '__');

  const cases: SubcommandCase[] = [];
  allSubcommands(root, commandFunction, cases);
  cases.sort((a, b) =>
    a.parent === b.parent
      ? a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : 0
      : a.parent < b.parent
        ? -1
        : 1,
  );
  const subcommandCases = cases
    .map(
      (entry) =>
        `\n            ${entry.parent},${entry.name})\n                cmd="${entry.functionName}"\n                ;;`,
    )
    .join('');

  const rootOptions = allOptionsForPath(root, commandFunction);
  const rootDetails = optionDetailsForPath(root, commandFunction);

  const descendantPaths = flattenTree(root)
    .slice(1)
    .map((node) => functionName(node.binPath))
    .sort();
  const unique = [...new Set(descendantPaths)];

  const details = unique
    .map((path) => {
      const level = path.split('__subcmd__').length;
      const options = allOptionsForPath(root, path);
      const optionDetails = optionDetailsForPath(root, path);
      return `\n        ${path})\n            opts="${options}"\n            if [[ \${cur} == -* || \${COMP_CWORD} -eq ${level} ]] ; then\n                COMPREPLY=( $(compgen -W "\${opts}" -- "\${cur}") )\n                return 0\n            fi\n            case "\${prev}" in${optionDetails}\n                *)\n                    COMPREPLY=()\n                    ;;\n            esac\n            COMPREPLY=( $(compgen -W "\${opts}" -- "\${cur}") )\n            return 0\n            ;;`;
    })
    .join('');

  return `_${name}() {
    local i cur prev opts cmd
    COMPREPLY=()
    if [[ "\${BASH_VERSINFO[0]}" -ge 4 ]]; then
        cur="$2"
    else
        cur="\${COMP_WORDS[COMP_CWORD]}"
    fi
    prev="$3"
    cmd=""
    opts=""

    for i in "\${COMP_WORDS[@]:0:COMP_CWORD}"
    do
        case "\${cmd},\${i}" in
            ",$1")
                cmd="${commandFunction}"
                ;;${subcommandCases}
            *)
                ;;
        esac
    done

    case "\${cmd}" in
        ${commandFunction})
            opts="${rootOptions}"
            if [[ \${cur} == -* || \${COMP_CWORD} -eq 1 ]] ; then
                COMPREPLY=( $(compgen -W "\${opts}" -- "\${cur}") )
                return 0
            fi
            case "\${prev}" in${rootDetails}
                *)
                    COMPREPLY=()
                    ;;
            esac
            COMPREPLY=( $(compgen -W "\${opts}" -- "\${cur}") )
            return 0
            ;;${details}
    esac
}

if [[ "\${BASH_VERSINFO[0]}" -eq 4 && "\${BASH_VERSINFO[1]}" -ge 4 || "\${BASH_VERSINFO[0]}" -gt 4 ]]; then
    complete -F _${name} -o nosort -o bashdefault -o default ${name}
else
    complete -F _${name} -o bashdefault -o default ${name}
fi
`;
}
