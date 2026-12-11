#!/usr/bin/env node
/**
 * Beta profile override, protocol v1.
 *
 * Same protocol as `alpha-override.mjs`; the config delta is different on
 * purpose so a mixed-up binding is visible in the expected file.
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
config['log-level'] = 'debug';
config.rules = [
  ...(Array.isArray(config.rules) ? config.rules : []),
  'DOMAIN-SUFFIX,script.beta.example,PROXY',
];

process.stdout.write(JSON.stringify({ schemaVersion: 1, config }));
