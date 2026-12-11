// Minimal example of the v1 script-override protocol.
//
// Copy to ~/.config/clashtui/extensions/override.mjs and set
// `enabled = true` in extensions.toml to activate.
//
// SECURITY: this is LOCAL TRUSTED CODE. It runs with the invoking user's
// privileges and can read subscription URLs / tokens / secrets from the
// config. Only enable scripts you wrote or trust. There is no sandbox.
//
// Protocol v1 (stdin -> stdout, UTF-8, exactly one JSON object each way):
//   in : { "schemaVersion": 1, "profile": {"name": ...}, "config": {...} }
//   out: { "schemaVersion": 1, "config": {...} }
// The script receives the FULL candidate config (after the built-in
// core_override_config.yaml merge) and must return the FULL config.
// stdout is data only; diagnostics must go to stderr.

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

const input = JSON.parse(raw);
if (
  input.schemaVersion !== 1 ||
  !input.config ||
  typeof input.config !== "object" ||
  Array.isArray(input.config)
) {
  throw new Error("unsupported input format (expected schemaVersion 1 + config object)");
}

const config = input.config;

// Example: change one safe, well-known field.
config["log-level"] = "warning";

// NOTE: chain proxies are NOT a UI feature and are NOT hard-coded here.
// If you need chained routing, use native Mihomo fields (e.g. `dialer-proxy`),
// Provider `override` / `override-expr`, or edit `config` directly with valid
// Mihomo keys. The code never assumes a node named ENTRY/EXIT exists.

process.stdout.write(JSON.stringify({ schemaVersion: 1, config }));
