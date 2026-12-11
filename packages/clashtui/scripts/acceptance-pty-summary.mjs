export function parseChecksPassedSummary(output) {
  const summaries = [...output.matchAll(/^(\d+)\/(\d+) checks passed$/gm)];
  if (summaries.length !== 1) {
    throw new Error('installed TUI acceptance output has no unique checks-passed summary');
  }

  const [, passed, total] = summaries[0];
  if (passed !== total) {
    throw new Error(`installed TUI acceptance reported ${passed}/${total} checks passed`);
  }
  return `${passed}/${total}`;
}
