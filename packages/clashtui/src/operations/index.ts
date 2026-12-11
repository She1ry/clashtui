/**
 * Persistent operation log and its result/epoch contract.
 */

export * from './types.js';
export {
  OperationStore,
  operationStorePaths,
} from './store.js';
export type {
  AcceptOperationRequest,
  CommittedOperationEvidence,
  OperationStoreOptions,
  OperationStorePaths,
  PruneOperationsResult,
} from './store.js';
