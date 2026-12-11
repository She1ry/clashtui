/**
 * Retired direct-write commands.
 *
 * The release has no config-root writer behind these names, so they are gone
 * from the command model — which also keeps them out of `--help` and the shell
 * completion tree. They are matched from raw argv before parsing so the CLI can
 * name the managed entry that replaced each one instead of reporting an unknown
 * command (spec: management-interface "Single managed entry path").
 */

interface RetiredSpec {
  /** Tokens as the user types them, after any global options. */
  readonly tokens: readonly string[];
  /** Why the command is gone, in one clause. */
  readonly reason: string;
  /** The managed command that performs the job, when one exists. */
  readonly replacement?: string;
  /** Extra truth to state when no command replaced it. */
  readonly note?: string;
}

const NO_IMPORT =
  'this release only creates fresh managed instances; it never imports an old ' +
  'config tree, database or service';

const RETIRED: readonly RetiredSpec[] = [
  {
    tokens: ['profile', 'select'],
    reason: 'profile switching writes through the daemon',
    replacement: 'clashtui --instance=<DIR> profile use --name=<NAME>',
  },
  {
    tokens: ['profile', 'update'],
    reason: 'subscription refresh writes through the daemon',
    replacement: 'clashtui --instance=<DIR> profile refresh [--name=<NAME>]',
  },
  {
    tokens: ['service', 'restart'],
    reason: 'the direct service writer is retired',
    replacement:
      'clashtui --instance=<DIR> service start|status|install|remove for the core unit',
    note:
      'no managed command restarts the core: use service stop-free verbs on the unit, ' +
      'or clashtui --instance=<DIR> daemon start|stop|status for the manager alone',
  },
  {
    tokens: ['service', 'stop'],
    reason: 'the direct service writer is retired',
    replacement:
      'clashtui --instance=<DIR> daemon stop for the manager, which leaves the core running',
    note: 'clashtui --instance=<DIR> service remove unregisters the core unit',
  },
  {
    tokens: ['update', 'clashtui'],
    reason: 'the package is not self-updating',
    replacement: 'the installer of the release channel, then clashtui --version to confirm',
  },
  {
    tokens: ['update', 'mihomo'],
    reason: 'core maintenance is instance-scoped and verified',
    replacement:
      'clashtui --instance=<DIR> core update [--channel=stable|alpha], with core rollback to reverse it',
  },
  { tokens: ['migrate', 'plan'], reason: NO_IMPORT, note: 'add profiles with clashtui --instance=<DIR> profile add (--url=<URL>|--file=<FILE>)' },
  { tokens: ['migrate', 'apply'], reason: NO_IMPORT, note: 'add profiles with clashtui --instance=<DIR> profile add (--url=<URL>|--file=<FILE>)' },
  { tokens: ['migrate', 'resume'], reason: NO_IMPORT, note: 'add profiles with clashtui --instance=<DIR> profile add (--url=<URL>|--file=<FILE>)' },
];

/** A retired command this argv selects, or `null` when it is not one. */
export function retiredCommand(argv: readonly string[]): string | null {
  // Global options carry values, so the command name is matched as a
  // contiguous run inside the non-option tokens rather than at a fixed index.
  const names = argv.filter((token) => !token.startsWith('-'));
  for (const spec of RETIRED) {
    const matched = names
      .slice(0, names.length - spec.tokens.length + 1)
      .some((_, start) =>
        spec.tokens.every((token, offset) => names[start + offset] === token),
      );
    if (!matched) continue;
    const lines = [
      `Error: 'clashtui ${spec.tokens.join(' ')}' was removed: ${spec.reason}.`,
    ];
    if (spec.replacement !== undefined) lines.push(`Use ${spec.replacement} instead.`);
    if (spec.note !== undefined) lines.push(spec.note);
    lines.push('No legacy config or database is read, written or deleted.');
    return `${lines.join('\n')}\n`;
  }
  if (
    argv.some((token) => token === '--config-dir' || token.startsWith('--config-dir='))
  ) {
    return (
      "Error: '--config-dir' was removed: the direct config root no longer exists. " +
      'Select a managed instance with --instance=<DIR> or CLASHTUI_INSTANCE.\n'
    );
  }
  return null;
}
