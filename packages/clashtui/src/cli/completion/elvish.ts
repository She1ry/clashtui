/** clap_complete 4.6.5 elvish generator. */

import type { CompletionNode, CompletionOption } from './tree.js';

function escapeString(value: string): string {
  return value.replace(/'/g, "''");
}

function escapeHelp(help: string | undefined, fallback: string): string {
  return help === undefined
    ? fallback
    : escapeString(help.replace(/\n/g, ' '));
}

function appendOption(parts: string[], option: CompletionOption): void {
  if (option.short !== undefined) {
    const tooltip = escapeHelp(option.help, option.short);
    parts.push(`cand -${option.short} '${tooltip}'`);
  }
  const tooltip = escapeHelp(option.help, option.long);
  parts.push(`cand --${option.long} '${tooltip}'`);
}

function generateInner(node: CompletionNode, previous: string): string {
  const commandNames =
    previous === ''
      ? [node.binPath]
      : [node.name].map((name) => `${previous};${name}`);

  const completions: string[] = [];
  for (const option of node.options.filter((entry) => entry.takesValue)) {
    appendOption(completions, option);
  }
  for (const option of node.options.filter((entry) => !entry.takesValue)) {
    appendOption(completions, option);
  }
  for (const child of node.subcommands) {
    completions.push(`cand ${child.name} '${escapeHelp(child.about, child.name)}'`);
  }

  const body = completions.map((line) => `\n            ${line}`).join('');
  let cases = '';
  for (const commandName of commandNames) {
    cases += `\n        &'${commandName}'= {${body}\n        }`;
  }
  for (const child of node.subcommands) {
    for (const commandName of commandNames) {
      cases += generateInner(child, commandName);
    }
  }
  return cases;
}

export function generateElvish(root: CompletionNode): string {
  return `
use builtin;
use str;

set edit:completion:arg-completer[${root.name}] = {|@words|
    fn spaces {|n|
        builtin:repeat $n ' ' | str:join ''
    }
    fn cand {|text desc|
        edit:complex-candidate $text &display=$text' '(spaces (- 14 (wcswidth $text)))$desc
    }
    var command = '${root.name}'
    for word $words[1..-1] {
        if (str:has-prefix $word '-') {
            break
        }
        set command = $command';'$word
    }
    var completions = [${generateInner(root, '')}
    ]
    \$completions[\$command]
}
`;
}
