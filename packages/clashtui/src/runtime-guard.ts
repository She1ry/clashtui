/**
 * Runtime floor for the shipped executables.
 *
 * Kept dependency-free on purpose: Node links and parses an ES module's whole
 * static graph before any module body runs, so a version check placed *after*
 * `import { main }` never executes. The entries check here first and only then
 * `await import()` the real graph.
 *
 * The reason it has to work that way: a transitive dependency uses a
 * regular-expression flag that Node 18 rejects while the module is still being
 * parsed, so an old runtime failed with
 *
 *   SyntaxError: Invalid regular expression flags
 *
 * from inside `node_modules` — a stack trace that never mentions the actual
 * problem. A stock Ubuntu's `/usr/bin/node` hits this even when a newer Node
 * exists elsewhere on PATH, because the shebang resolves `env node` at run time
 * rather than reusing the interpreter the installer checked.
 */

export const MIN_NODE_MAJOR = 22;

export function nodeMajorOf(version: string): number {
  const parsed = Number.parseInt(version.replace(/^v/, ''), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Exit with a stated reason when the interpreter is too old. Both entry points
 * share the wording so a user sees the same instruction from `clashtui` and
 * `clashtui-daemon`.
 */
export function runtimeFloorMessage(nodeVersion: string): string {
  return (
    `clashtui needs Node.js ${String(MIN_NODE_MAJOR)} or newer; this process is running ${nodeVersion}.\n` +
    `The interpreter it resolved: ${process.execPath}\n` +
    'Install or load a newer Node.js LTS, then run the command again. ' +
    'Nothing was read, written or started.\n'
  );
}

/**
 * Returns the text to report when the runtime is too old, otherwise null.
 * A non-Node build (or a stripped `process.versions`) fails closed.
 */
export function unsupportedRuntime(
  nodeVersion: string | undefined = process.versions?.node,
): string | null {
  if (nodeVersion === undefined || nodeVersion === '') return runtimeFloorMessage('unknown');
  return nodeMajorOf(nodeVersion) >= MIN_NODE_MAJOR ? null : runtimeFloorMessage(nodeVersion);
}
