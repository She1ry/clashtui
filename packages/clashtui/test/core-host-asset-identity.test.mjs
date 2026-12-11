import assert from 'node:assert/strict';
import { test } from 'node:test';

import { coreArchFor, normalizeArch, selectCoreAsset } from '../dist/index.js';

test('the running Linux architecture maps to its exact Mihomo release asset', () => {
  const runtimeArch = process.arch;
  const expectedArch = coreArchFor(runtimeArch);
  const alternateArch = expectedArch === 'amd64' ? 'arm64' : 'amd64';
  const assetName = `mihomo-linux-${expectedArch}-v1.19.0.gz`;
  const alternateAsset = `mihomo-linux-${alternateArch}-v1.19.0.gz`;
  const checksums = {
    [assetName]: 'a'.repeat(64),
    [alternateAsset]: 'b'.repeat(64),
  };

  assert.equal(normalizeArch(runtimeArch), expectedArch);

  const selection = selectCoreAsset(
    {
      tag: 'v1.19.0',
      prerelease: false,
      assets: [
        { name: alternateAsset, url: `https://example.invalid/${alternateAsset}` },
        { name: assetName, url: `https://example.invalid/${assetName}` },
      ],
    },
    { arch: runtimeArch, channel: 'stable', checksums },
  );

  assert.equal(selection.arch, expectedArch);
  assert.equal(selection.assetName, assetName);
  assert.equal(selection.sha256, checksums[assetName]);
  assert.equal(selection.assetUrl, `https://example.invalid/${assetName}`);
});
