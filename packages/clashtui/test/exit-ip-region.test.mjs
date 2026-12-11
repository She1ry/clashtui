/**
 * Exit-check regions (`optimize-tui-daily-experience`, task 2.1).
 *
 * The report gains a country/region only when the body that produced an address
 * also describes that address. These tests hold the line the spec draws:
 *
 * - the address, its source, its target and its time are always reported;
 * - a region is never borrowed from another source or another address;
 * - a body that only knows a place (no address) or that names two different
 *   addresses contributes no region and no address;
 * - a proxy host that looks like a country (`jp-tokyo…`) is not evidence, and
 *   nothing here knows about node names in the first place.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ExitIpService } from '../dist/index.js';

const NOW = '2026-11-30T12:00:00.000Z';

function fakeSources(responses) {
  const calls = [];
  const request = async (input) => {
    calls.push(input);
    const value = responses[input.url];
    if (value === undefined) throw new Error(`no fake response for ${input.url}`);
    if (value instanceof Error) throw value;
    return {
      statusCode: value.status ?? 200,
      headers: {},
      body: Buffer.from(value.body),
    };
  };
  return { request, calls };
}

function serviceFor(responses, sources) {
  const { request, calls } = fakeSources(responses);
  return {
    calls,
    service: new ExitIpService({
      request,
      now: () => new Date(NOW),
      sources,
    }),
  };
}

const SOURCES = [
  { id: 'geo', url: 'https://geo.invalid/json' },
  { id: 'plain', url: 'https://plain.invalid' },
];

test('a region comes from the body that produced the address, tagged with its source', async () => {
  const { service } = serviceFor(
    {
      'https://geo.invalid/json': {
        body: JSON.stringify({
          ip: '198.51.100.7',
          country: '美国',
          country_iso: 'US',
          region_name: '加利福尼亚',
          city: '洛杉矶',
        }),
      },
      'https://plain.invalid': { body: '198.51.100.7\n' },
    },
    SOURCES,
  );
  const report = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });

  assert.equal(report.ip, '198.51.100.7');
  assert.equal(report.consistent, true);
  assert.equal(report.regionStatus, 'reported');
  assert.deepEqual(report.region, {
    country: '美国',
    countryCode: 'US',
    region: '加利福尼亚',
    city: '洛杉矶',
    sourceId: 'geo',
    approximate: true,
  });

  const geo = report.sources.find((entry) => entry.sourceId === 'geo');
  const plain = report.sources.find((entry) => entry.sourceId === 'plain');
  assert.equal(geo?.target, 'geo.invalid');
  assert.equal(plain?.target, 'plain.invalid');
  assert.equal(geo?.checkedAt, NOW);
  assert.equal(plain?.checkedAt, NOW);
  assert.equal(geo?.regionStatus, 'reported');
  assert.equal(plain?.regionStatus, 'not_reported');
  assert.equal(plain?.region, null, 'the address alone is not a place');
});

test('a region is never borrowed from another source or address', async () => {
  const { service } = serviceFor(
    {
      'https://geo.invalid/json': { body: '{"ip":"198.51.100.9","country":"日本","city":"东京"}' },
      'https://plain.invalid': { body: '{"ip":"203.0.113.7"}' },
    },
    SOURCES,
  );
  const report = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });

  assert.equal(report.consistent, false);
  assert.equal(report.ip, null);
  assert.equal(report.region, null, 'two addresses have no single place');
  assert.equal(report.regionStatus, 'disagreeing');
  // Each source keeps its own answer; nothing is merged into "the" exit.
  const geo = report.sources.find((entry) => entry.sourceId === 'geo');
  assert.equal(geo?.ip, '198.51.100.9');
  assert.equal(geo?.region?.city, '东京');
  const plain = report.sources.find((entry) => entry.sourceId === 'plain');
  assert.equal(plain?.ip, '203.0.113.7');
  assert.equal(plain?.region, null);
});

test('a place without an address, or two addresses in one body, contributes nothing', async () => {
  const { service } = serviceFor(
    {
      'https://geo.invalid/json': { body: '{"country":"德国","city":"法兰克福"}' },
      'https://plain.invalid': { body: '{"ip":"198.51.100.7","query":"203.0.113.9","country":"德国"}' },
    },
    SOURCES,
  );
  const report = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });

  assert.equal(report.ip, null);
  assert.equal(report.region, null);
  assert.equal(report.regionStatus, 'source_failed');
  for (const entry of report.sources) {
    assert.equal(entry.status, 'invalid_body', entry.sourceId);
    assert.equal(entry.region, null, `${entry.sourceId} kept an unassociated region`);
    assert.equal(entry.regionStatus, 'unassociated', entry.sourceId);
  }
});

test('a failing source is a failure, not a place', async () => {
  const { service } = serviceFor(
    {
      'https://geo.invalid/json': new Error('proxy connect ECONNREFUSED'),
      'https://plain.invalid': { body: '{"ip":"198.51.100.7"}' },
    },
    SOURCES,
  );
  const report = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });

  assert.equal(report.ip, '198.51.100.7');
  assert.equal(report.region, null);
  assert.equal(report.regionStatus, 'not_reported');
  const geo = report.sources.find((entry) => entry.sourceId === 'geo');
  assert.equal(geo?.status, 'request_failed');
  assert.equal(geo?.regionStatus, 'source_failed');
  assert.equal(geo?.error, 'proxy connect ECONNREFUSED');

  const nothing = serviceFor(
    {
      'https://geo.invalid/json': new Error('timed out'),
      'https://plain.invalid': { status: 503, body: 'unavailable' },
    },
    SOURCES,
  );
  const failed = await nothing.service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(failed.ip, null);
  assert.equal(failed.regionStatus, 'source_failed');
  assert.deepEqual(
    failed.sources.map((entry) => entry.status),
    ['timeout', 'request_failed'],
  );
});

test('a proxy host that looks like a country is not evidence of a region', async () => {
  // The only inputs are the response bodies; the proxy address is where the
  // request goes, never where the exit is assumed to be. There is no node name
  // in this service at all, which is the point.
  const { service, calls } = serviceFor(
    {
      'https://geo.invalid/json': { body: '{"ip":"203.0.113.42"}' },
      'https://plain.invalid': { body: '203.0.113.42\n' },
    },
    SOURCES,
  );
  const report = await service.check({
    proxyAddr: 'http://jp-tokyo-node-07.example:7890',
  });

  assert.equal(report.ip, '203.0.113.42');
  assert.equal(report.region, null, 'a hostname token must not become a country');
  assert.equal(report.regionStatus, 'not_reported');
  assert.equal(calls.every((call) => call.proxy === 'http://jp-tokyo-node-07.example:7890'), true);
  for (const entry of report.sources) {
    assert.equal(entry.region, null);
    assert.equal(entry.regionStatus, 'not_reported');
  }
});

test('the region survives a cache hit and stays tied to its source', async () => {
  const { service, calls } = serviceFor(
    {
      'https://geo.invalid/json': { body: '{"ip":"198.51.100.7","country":"美国","city":"洛杉矶"}' },
      'https://plain.invalid': { body: '198.51.100.7' },
    },
    SOURCES,
  );
  await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  const cached = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(calls.length, 2, 'a cached check performs no request');
  assert.equal(cached.cached, true);
  assert.equal(cached.region?.sourceId, 'geo');
  assert.equal(cached.regionStatus, 'reported');
  assert.equal(cached.region?.approximate, true);
});
