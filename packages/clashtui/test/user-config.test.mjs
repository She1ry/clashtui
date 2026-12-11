import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  DEFAULT_USER_CONFIG_YAML,
  UserConfigError,
  assertPrivateUserConfigFile,
  ensureUserConfigFile,
  parseUserConfigText,
  redactUserConfig,
  resolveUserConfigPath,
  writeUserConfigFile,
} from '../dist/index.js';

const PROFILE_ID = 'prof_0123456789abcdef01234567';

function privateFixture() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-user-config-'));
  const configDir = join(root, 'clashtui');
  mkdirSync(configDir, { mode: 0o700 });
  return {
    root,
    configDir,
    path: join(configDir, 'clashtui.yaml'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function configWithCredential() {
  return `schemaVersion: 1
activeProfileId: ${PROFILE_ID}
network:
  ports:
    mixed: 7890
    http: null
    socks: null
    redir: null
    tproxy: null
  tun:
    enabled: false
profiles:
  - profileId: ${PROFILE_ID}
    name: primary
    source:
      kind: url
      url: https://user:super-secret@example.invalid/subscribe?token=another-secret
    schedule:
      enabled: true
      intervalSeconds: 21600
    settings:
      mode: rule
      tun:
        enable: false
    selections: {}
ui:
  language: zh
`;
}

test('versioned YAML accepts supported fields and rejects unknown or invalid values', () => {
  const parsed = parseUserConfigText(configWithCredential());
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.profiles[0].profileId, PROFILE_ID);
  assert.equal(parsed.profiles[0].schedule.intervalSeconds, 21600);
  assert.equal(parsed.network.tun.enabled, false);

  assert.throws(
    () => parseUserConfigText(`${DEFAULT_USER_CONFIG_YAML}unknownSetting: true\n`),
    (error) => error instanceof UserConfigError && /unknown key.*unknownSetting/.test(error.message),
  );
  assert.throws(
    () => parseUserConfigText(configWithCredential().replace('intervalSeconds: 21600', 'intervalSeconds: 12')),
    /profiles\[0\]\.schedule\.intervalSeconds: must be >= 300/,
  );
  assert.throws(
    () => parseUserConfigText(configWithCredential().replace('enabled: true\n      intervalSeconds', 'enabled: true\n      extra: no\n      intervalSeconds')),
    /profiles\[0\]\.schedule: unknown key.*extra/,
  );
  const localProfile = configWithCredential().replace(
    'kind: url\n      url: https://user:super-secret@example.invalid/subscribe?token=another-secret',
    'kind: file\n      path: /tmp/alpha.yaml',
  );
  assert.throws(
    () => parseUserConfigText(localProfile),
    /profiles\[0\]\.schedule: local file profiles cannot have an enabled refresh schedule/,
  );
  assert.throws(
    () => parseUserConfigText(configWithCredential().replace('enabled: true', 'enabled: false')),
    /profiles\[0\]\.schedule\.intervalSeconds: must be null when the schedule is disabled/,
  );
});

test('default creation is private, TUN-off, and never overwrites an existing YAML file', () => {
  const fixture = privateFixture();
  try {
    const result = ensureUserConfigFile(fixture.path);
    assert.equal(result.config.network.tun.enabled, false);
    assert.equal(result.config.profiles.length, 0);
    assert.equal(statSync(fixture.path).mode & 0o777, 0o600);
    assert.equal(statSync(fixture.configDir).mode & 0o777, 0o700);

    const external = '# user edit; do not replace\ninvalid: [';
    writeFileSync(fixture.path, external, { mode: 0o600 });
    assert.throws(() => ensureUserConfigFile(fixture.path), UserConfigError);
    assert.equal(readFileSync(fixture.path, 'utf8'), external);
  } finally {
    fixture.cleanup();
  }
});

test('private-file validation checks owner-only mode and refuses symlinks', () => {
  const fixture = privateFixture();
  try {
    const file = join(fixture.configDir, 'script.js');
    writeFileSync(file, 'export default {}', { mode: 0o600 });
    assertPrivateUserConfigFile(file);
    chmodSync(file, 0o640);
    assert.throws(() => assertPrivateUserConfigFile(file), /expected 0600/);

    const target = join(fixture.configDir, 'target.js');
    writeFileSync(target, 'safe', { mode: 0o600 });
    const link = join(fixture.configDir, 'linked.js');
    // Symlinks are intentionally rejected even if their target is private.
    symlinkSync(target, link);
    assert.throws(() => assertPrivateUserConfigFile(link), /must be a regular file/);
  } finally {
    fixture.cleanup();
  }
});

test('atomic writer preserves private mode and redacted output excludes subscription locations', () => {
  const fixture = privateFixture();
  try {
    const config = parseUserConfigText(configWithCredential());
    const result = writeUserConfigFile(fixture.path, config);
    assert.match(result.digest, /^[a-f0-9]{64}$/);
    assert.equal(statSync(fixture.path).mode & 0o777, 0o600);

    const redacted = JSON.stringify(redactUserConfig(config));
    assert.doesNotMatch(redacted, /super-secret|another-secret|example\.invalid/);
    assert.match(redacted, /<redacted>/);
  } finally {
    fixture.cleanup();
  }
});

test('YAML parse diagnostics do not echo malformed subscription credentials', () => {
  const malformed = `schemaVersion: 1\nsource: "https://user:top-secret@example.invalid/token\n`;
  assert.throws(
    () => parseUserConfigText(malformed),
    (error) => error instanceof UserConfigError &&
      /invalid YAML/.test(error.message) &&
      !/top-secret|example\.invalid/.test(error.message),
  );
});

test('user config path honors absolute XDG_CONFIG_HOME and falls back to HOME', () => {
  assert.equal(
    resolveUserConfigPath({ XDG_CONFIG_HOME: '/tmp/user-xdg', HOME: '/home/test' }),
    '/tmp/user-xdg/clashtui/clashtui.yaml',
  );
  assert.equal(
    resolveUserConfigPath({ XDG_CONFIG_HOME: 'relative', HOME: '/home/test' }),
    '/home/test/.config/clashtui/clashtui.yaml',
  );
  assert.throws(() => resolveUserConfigPath({}), /absolute XDG_CONFIG_HOME or HOME/);
});
