/**
 * Preview text must not collapse "the script ran" and "the core accepted it".
 *
 * The dialog and the CLI summary are the only place a user sees the verdict, so
 * an un-run script (the TUI's `v` sends `runScript: false`) has to read as an
 * exclusion rather than a pass.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { overridePreviewText } from '../dist/application/override-preview-text.js';

const SUMMARY = {
  proxies: 80,
  proxyGroups: 9,
  rules: 62,
  proxyProviders: 0,
  ruleProviders: 0,
};

test('counts render as values, not as "unknown"', () => {
  const text = overridePreviewText({
    summary: SUMMARY,
    runsScript: false,
    scriptExecuted: false,
    validated: true,
    fullyValidated: true,
  });
  assert.match(text, /^summary: 80 proxies · 9 proxyGroups · 62 rules · 0 proxyProviders · 0 ruleProviders$/m);
  assert.doesNotMatch(text, /summary: unknown/);
});

test('a script that was executed and checked reads as fully validated', () => {
  const text = overridePreviewText({
    summary: SUMMARY,
    runsScript: true,
    scriptExecuted: true,
    validated: true,
    fullyValidated: true,
    note: 'the trusted script was executed in a staging area; it may have external side effects; the candidate passed the core configuration check',
  });
  assert.match(text, /^script: executed in staging$/m);
  assert.match(text, /^core check: passed$/m);
  assert.match(text, /^fully validated: yes$/m);
});

test('a skipped script never reads as validated', () => {
  const text = overridePreviewText({
    summary: SUMMARY,
    runsScript: true,
    scriptExecuted: false,
    validated: true,
    fullyValidated: false,
  });
  assert.match(text, /^script: not executed$/m);
  assert.match(text, /^core check: passed \(script not run\)$/m);
  assert.match(text, /^fully validated: no$/m);
});

test('a missing validator reads as not run, never as passed', () => {
  const text = overridePreviewText({
    summary: SUMMARY,
    runsScript: true,
    scriptExecuted: true,
    validated: false,
    fullyValidated: false,
    note: 'the trusted script was executed in a staging area; it may have external side effects; no core configuration check was run, so this candidate is unverified',
  });
  assert.match(text, /^core check: not run$/m);
  assert.doesNotMatch(text, /passed/);
  assert.match(text, /^note: .*no core configuration check was run/m);
});

test('no bound script is distinguished from a skipped one', () => {
  const text = overridePreviewText({
    summary: SUMMARY,
    runsScript: false,
    scriptExecuted: false,
    validated: true,
    fullyValidated: true,
  });
  assert.match(text, /^script: none bound$/m);
});
