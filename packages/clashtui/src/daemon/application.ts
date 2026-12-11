/**
 * Application route surface for the daemon (task 9.2).
 *
 * The server owns authentication, body limits and envelopes; this interface
 * owns business dispatch. The production application is assembled from the
 * application-layer use cases, while tests can inject a fake that never touches
 * a real instance or controller.
 */

import type { JsonValue } from '../config/json.js';
import type { IpcErrorCode } from '../ipc/protocol.js';
import type { CoreState } from '../application/activation.js';

export interface CoreStatusSnapshot {
  readonly state: CoreState;
  readonly version: string | null;
}

/**
 * Measured throughput of the running core.
 *
 * `null` rates mean "a sample was taken but a rate needs two", which is what a
 * freshly started daemon reports for a moment. The whole field being absent
 * means something different: no traffic could be measured at all.
 */
export interface TrafficSnapshot {
  readonly uploadBps: number | null;
  readonly downloadBps: number | null;
  readonly sampledAt: string;
}

export interface DaemonApplication {
  dispatch(
    method: string,
    path: string,
    body: unknown,
  ): Promise<JsonValue>;
  /**
   * Read-only core state and version for the status snapshot. It must degrade
   * to `unknown`/`null` instead of throwing, because a status read may not fail
   * just because the controller is unreachable.
   */
  readonly coreStatus?: () => Promise<CoreStatusSnapshot>;
  /**
   * Measured traffic for the status snapshot; absent when nothing can be
   * measured. Like `coreStatus` it must degrade to `null`, never throw.
   */
  readonly traffic?: () => Promise<TrafficSnapshot | null>;
}

export class ApplicationError extends Error {
  readonly code: IpcErrorCode;
  constructor(code: IpcErrorCode, message: string) {
    super(message);
    this.name = 'ApplicationError';
    this.code = code;
  }
}
