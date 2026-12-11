#!/usr/bin/env node
/**
 * Alpha profile override, protocol v1.
 *
 * Reads one `{schemaVersion:1, profile:{name}, config}` object on stdin and
 * writes one `{schemaVersion:1, config}` object on stdout. Deterministic: the
 * only outputs are the documented `log-level` and appended rule.
 */

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);

let request;
try {
  request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
} catch (error) {
  process.stderr.write(`invalid request JSON: ${error.message}\n`);
  process.exit(1);
}

if (request.schemaVersion !== 1 || typeof request.config !== 'object' || request.config === null) {
  process.stderr.write('unsupported request shape\n');
  process.exit(1);
}

const config = { ...request.config };
config['log-level'] = 'warning';
config.rules = [
  ...(Array.isArray(config.rules) ? config.rules : []),
  'DOMAIN-SUFFIX,script.alpha.example,PROXY',
];

process.stdout.write(JSON.stringify({ schemaVersion: 1, config }));
