/**
 * Text form for `override preview` results.
 *
 * Both the CLI summary and the TUI detail dialog render the same verdict, and
 * the verdict has three separate pieces of evidence: the script ran, the daemon
 * core accepted the candidate, and the candidate is therefore fully validated.
 * Collapsing them into one field is how an un-prechecked preview used to read as
 * a pass, so the split lives here and nowhere else.
 */

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * What the core check actually covered.
 *
 * Without running the script the built candidate excludes the bound script, so a
 * plain "passed" would read as "my script was validated". The exclusion is part
 * of the verdict, not a footnote.
 */
function coreCheckText(root: Record<string, unknown>): string {
  if (root['validated'] !== true) return 'not run';
  return root['runsScript'] === true && root['scriptExecuted'] !== true
    ? 'passed (script not run)'
    : 'passed';
}

export function overridePreviewText(payload: unknown): string {
  const root = record(payload) ?? {};
  const summary = record(root['summary']) ?? {};
  // `summary` is an object, not a string: rendering it as text produced
  // "summary: unknown" while the counts were right there in the payload.
  const counts = (['proxies', 'proxyGroups', 'rules', 'proxyProviders', 'ruleProviders'] as const)
    .map((key) => [key, numberOrNull(summary[key])] as const)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => `${String(value)} ${key}`);
  const script =
    root['runsScript'] !== true
      ? 'none bound'
      : root['scriptExecuted'] === true
        ? 'executed in staging'
        : 'not executed';
  const lines = [
    `summary: ${counts.length === 0 ? 'unknown' : counts.join(' · ')}`,
    `script: ${script}`,
    `core check: ${coreCheckText(root)}`,
    `fully validated: ${root['fullyValidated'] === true ? 'yes' : 'no'}`,
    `restart required: ${root['restartRequired'] === true ? 'yes' : 'no'}`,
    ...(Array.isArray(root['forcedKeys']) && root['forcedKeys'].length > 0
      ? [`forced keys: ${root['forcedKeys'].join(', ')}`]
      : []),
    ...(text(root['note']) === null ? [] : [`note: ${String(root['note'])}`]),
  ];
  return lines.join('\n');
}
