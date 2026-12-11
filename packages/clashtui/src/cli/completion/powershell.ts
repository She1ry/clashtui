/** clap_complete 4.6.5 PowerShell generator. */

import type { CompletionNode, CompletionOption } from './tree.js';

function escapeString(value: string): string {
  return value.replace(/'/g, "''").replace(/\u2019/g, "'\u2019");
}

function escapeHelp(help: string | undefined, fallback: string): string {
  if (help === undefined || help === '') return fallback;
  return escapeString(help.replace(/\n/g, ' '));
}

function appendOption(parts: string[], option: CompletionOption): void {
  const help = escapeHelp(option.help, option.long);
  if (option.short !== undefined) {
    const second = option.short === option.short.toUpperCase()
      ? `-${option.short} `
      : `-${option.short}`;
    parts.push(
      `[CompletionResult]::new('-${option.short}', '${second}', [CompletionResultType]::ParameterName, '${help}')`,
    );
  }
  parts.push(
    `[CompletionResult]::new('--${option.long}', '--${option.long}', [CompletionResultType]::ParameterName, '${help}')`,
  );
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
    completions.push(
      `[CompletionResult]::new('${child.name}', '${child.name}', [CompletionResultType]::ParameterValue, '${escapeHelp(child.about, child.name)}')`,
    );
  }

  const body = completions.map((line) => `\n            ${line}`).join('');
  let cases = '';
  for (const commandName of commandNames) {
    cases += `\n        '${commandName}' {${body}\n            break\n        }`;
  }
  for (const child of node.subcommands) {
    for (const commandName of commandNames) {
      cases += generateInner(child, commandName);
    }
  }
  return cases;
}

export function generatePowerShell(root: CompletionNode): string {
  return `
using namespace System.Management.Automation
using namespace System.Management.Automation.Language

Register-ArgumentCompleter -Native -CommandName '${root.name}' -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)

    $commandElements = $commandAst.CommandElements
    $command = @(
        '${root.name}'
        for ($i = 1; $i -lt $commandElements.Count; $i++) {
            $element = $commandElements[$i]
            if ($element -isnot [StringConstantExpressionAst] -or
                $element.StringConstantType -ne [StringConstantType]::BareWord -or
                $element.Value.StartsWith('-') -or
                $element.Value -eq $wordToComplete) {
                break
        }
        $element.Value
    }) -join ';'

    $completions = @(switch ($command) {${generateInner(root, '')}
    })

    $completions.Where{ $_.CompletionText -like "$wordToComplete*" } |
        Sort-Object -Property ListItemText
}
`;
}
