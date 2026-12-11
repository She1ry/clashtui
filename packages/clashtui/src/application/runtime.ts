/**
 * Production runtime adapter for the v2 publisher.
 *
 * The pre-check, reload and health probe are the *same* `Callbacks` used by
 * the legacy `deployLockedBytes` flow (`createMihomoCallbacks`), so there is
 * one reload/health implementation. Only the service-level restart and the
 * "is the core running" query are additional inputs.
 */

import type { ControllerClient } from '../controller/client.js';
import { createMihomoCallbacks } from '../extensions/runtime.js';
import type { PublishRuntime } from './publish.js';

export interface MihomoPublishRuntimeOptions {
  readonly binPath: string;
  readonly configDir: string;
  readonly client: ControllerClient;
  readonly isCoreRunning: () => Promise<boolean> | boolean;
  readonly restart?: () => Promise<void> | void;
  readonly healthTimeoutMs?: number;
  readonly healthRetryMs?: number;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

/** Build the publisher's runtime adapter from the shared callbacks. */
export function createMihomoPublishRuntime(
  options: MihomoPublishRuntimeOptions,
): PublishRuntime {
  const callbacks = createMihomoCallbacks({
    binPath: options.binPath,
    configDir: options.configDir,
    client: options.client,
    ...(options.healthTimeoutMs === undefined
      ? {}
      : { healthTimeoutMs: options.healthTimeoutMs }),
    ...(options.healthRetryMs === undefined
      ? {}
      : { healthRetryMs: options.healthRetryMs }),
    ...(options.environment === undefined
      ? {}
      : { environment: options.environment }),
  });
  return {
    check: callbacks.check,
    reload: callbacks.reload,
    health: callbacks.health,
    isCoreRunning: options.isCoreRunning,
    ...(options.restart === undefined ? {} : { restart: options.restart }),
  };
}
