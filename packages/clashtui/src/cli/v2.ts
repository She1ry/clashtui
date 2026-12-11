/**
 * v2 CLI to IPC client (tasks 9.2/9.3).
 *
 * Every command is a request to the daemon, with one deliberate exception:
 * `daemon start|stop` act on the manager *process*, which cannot start or stop
 * itself over its own control socket, so those two verbs go through the
 * instance service backend instead of IPC. Nothing here writes state, the
 * controller config or a lock file.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  controlSocketPath,
  controlTokenPath,
  instancePaths,
  readInstance,
  resolveRuntimeDir,
} from '../config/instance.js';
import { IpcClient, IpcClientError } from '../ipc/client.js';
import { overridePreviewText } from '../application/override-preview-text.js';
import { BackgroundService } from '../service/background.js';
import {
  ForegroundManagedService,
  foregroundServiceStatus,
  runForegroundLauncher,
} from '../service/foreground.js';
import type { Invocation } from './parse.js';
import type { CliIo, StartupEnvironment } from './run.js';

const EXIT_VERIFY = 3;
const EXIT_UNAVAILABLE = 4;

function mergedValues(invocation: Invocation): Map<string, unknown> {
  const values = new Map<string, unknown>();
  for (const level of invocation.levels) {
    for (const [key, value] of level.values) values.set(key, value);
  }
  return values;
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

function profilePath(values: Map<string, unknown>): string {
  const profile = values.get('profile');
  return typeof profile === 'string' && profile !== ''
    ? encode(profile)
    : 'active';
}

function nameOf(values: Map<string, unknown>): string {
  const name = values.get('name');
  if (typeof name !== 'string' || name === '') {
    throw new IpcClientError('invalid_request', 'this command requires --name');
  }
  return name;
}

interface AppRequest {
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  /** The daemon must receive the revision this edit was based on. */
  readonly expectsRevision?: boolean;
}

function appRequest(
  action: string,
  values: Map<string, unknown>,
): AppRequest | null {
  const profile = profilePath(values);
  switch (action) {
    case 'v2.status':
      return null;
    case 'mode.query':
      return { method: 'GET', path: '/mode' };
    case 'mode.rule':
    case 'mode.direct':
    case 'mode.global':
      return {
        method: 'POST',
        path: '/mode',
        body: { mode: action.slice('mode.'.length) },
      };
    case 'v2.profile.list':
    case 'profile.list':
      return { method: 'GET', path: '/profiles' };
    case 'v2.profile.use':
      return { method: 'POST', path: `/profiles/${encode(nameOf(values))}/use` };
    case 'v2.profile.show':
      return { method: 'GET', path: `/profiles/${encode(nameOf(values))}` };
    case 'v2.profile.add':
      return {
        method: 'POST',
        path: '/profiles',
        body: {
          name: nameOf(values),
          ...(values.get('url') === undefined ? {} : { url: values.get('url') }),
          ...(typeof values.get('file') === 'string'
            ? { file: resolve(values.get('file') as string) }
            : {}),
        },
      };
    case 'v2.profile.remove':
      return { method: 'DELETE', path: `/profiles/${encode(nameOf(values))}` };
    case 'v2.profile.refresh':
      return {
        method: 'POST',
        path: `/profiles/${encode(nameOf(values))}/refresh`,
        body: { noWait: values.get('no-wait') === true },
      };
    case 'v2.settings.show':
      return { method: 'GET', path: `/profiles/${profile}/settings` };
    case 'v2.settings.set':
      return {
        method: 'POST',
        path: `/profiles/${profile}/settings`,
        body: { key: values.get('key'), value: values.get('value') },
      };
    case 'v2.settings.reset':
      return {
        method: 'DELETE',
        path: `/profiles/${profile}/settings/${encode(String(values.get('key') ?? ''))}`,
      };
    case 'v2.schedule.show':
      return { method: 'GET', path: `/profiles/${profile}/schedule` };
    case 'v2.schedule.set':
      return {
        method: 'POST',
        path: `/profiles/${profile}/schedule`,
        body: { intervalSeconds: Number(values.get('interval')) },
        expectsRevision: true,
      };
    case 'v2.schedule.disable':
      return {
        method: 'DELETE',
        path: `/profiles/${profile}/schedule`,
        expectsRevision: true,
      };
    case 'v2.override.list':
      return { method: 'GET', path: `/profiles/${profile}/overrides` };
    case 'v2.override.import': {
      const file = values.get('file');
      if (typeof file !== 'string' || file === '') {
        throw new IpcClientError('invalid_request', 'override import requires --file');
      }
      // The absolute path travels with the import so `follow` never has to guess
      // where the bytes came from (a relative path is resolved here, once).
      const origin = resolve(file);
      return {
        method: 'POST',
        path: `/profiles/${profile}/overrides/import`,
        body: {
          kind: values.get('kind'),
          bytesBase64: readFileSync(file).toString('base64'),
          origin,
          follow: values.get('follow') === true,
        },
      };
    }
    case 'v2.override.follow': {
      const file = values.get('file');
      return {
        method: 'POST',
        path: `/profiles/${profile}/overrides/follow`,
        body: {
          enabled: true,
          ...(typeof file === 'string' && file !== '' ? { path: resolve(file) } : {}),
        },
      };
    }
    case 'v2.override.unfollow':
      return {
        method: 'POST',
        path: `/profiles/${profile}/overrides/follow`,
        body: { enabled: false },
      };
    case 'v2.override.use':
      return {
        method: 'POST',
        path: `/profiles/${profile}/overrides/bind`,
        body: { asset: values.get('asset') },
      };
    case 'v2.override.disable':
      return { method: 'POST', path: `/profiles/${profile}/overrides/disable` };
    case 'v2.override.preview':
      return {
        method: 'POST',
        path: `/profiles/${profile}/overrides/preview`,
        body: { runScript: values.get('run-script') === true },
      };
    case 'v2.proxy.list':
      return { method: 'GET', path: '/proxies' };
    case 'v2.proxy.test':
      return {
        method: 'POST',
        path: '/proxies/test',
        body: { group: values.get('group'), noWait: values.get('no-wait') === true },
      };
    case 'v2.proxy.select':
      return {
        method: 'POST',
        path: '/proxies/select',
        body: { group: values.get('group'), node: values.get('node') },
      };
    case 'v2.doctor':
      return {
        method: 'GET',
        path: `/doctor?network=${values.get('network') === true ? '1' : '0'}`,
      };
    case 'v2.ip':
      return {
        method: 'GET',
        path: `/ip?direct=${values.get('direct') === true ? '1' : '0'}`,
      };
    case 'v2.service.start':
    case 'v2.service.status':
    case 'v2.service.install':
    case 'v2.service.remove':
      return {
        method: 'POST',
        path: `/service/${action.slice('v2.service.'.length)}`,
      };
    case 'v2.core.status':
    case 'v2.core.install':
    case 'v2.core.update':
    case 'v2.core.rollback':
      return {
        method: 'POST',
        path: `/core/${action.slice('v2.core.'.length)}`,
        body: { channel: values.get('channel') },
      };
    case 'v2.daemon.start':
    case 'v2.daemon.stop':
      // Handled before the IPC client is built: a manager cannot start itself
      // over its own socket. See controlManager in this module.
      return null;
    default:
      return null;
  }
}

function errorCodeExits(code: string): number {
  if (
    code === 'daemon_unavailable' ||
    code === 'unauthorized' ||
    code === 'protocol_mismatch' ||
    code === 'ipc_timeout' ||
    code === 'invalid_response' ||
    code === 'needs_administration' ||
    code === 'manager_not_managed'
  ) {
    return EXIT_UNAVAILABLE;
  }
  if (code === 'outcome_unknown' || code === 'recovery_required') {
    return EXIT_VERIFY;
  }
  return 1;
}

function outcomeExit(data: unknown): number {
  if (typeof data !== 'object' || data === null) return 0;
  const record = data as Record<string, unknown>;
  const outcome = record['outcome'];
  if (typeof outcome === 'string') {
    if (outcome === 'outcome_unknown' || outcome === 'recovery_required') {
      return EXIT_VERIFY;
    }
    if (outcome.startsWith('failed') || outcome === 'interrupted') return 1;
  }
  if (record['state'] === 'failed') return 1;
  return 0;
}

function summary(data: unknown): string {
  if (typeof data === 'string') return `${data}\n`;
  return `${JSON.stringify(data, null, 2)}\n`;
}

/**
 * Start or stop the manager unit, never the core.
 *
 * A running manager cannot stop itself and a stopped manager cannot start
 * itself, so this is the one command family that is not an IPC request. The
 * instance record is read directly and the backend does the work; failures keep
 * the usual envelope and exit codes (`needs_administration` → unavailable).
 */
/**
 * The PID of the manager actually answering on this instance's socket.
 *
 * `null` means nothing is serving, which is the only case where a service-level
 * start/stop cannot disagree with reality.
 */
async function servingManagerPid(
  root: string,
  environment: StartupEnvironment,
): Promise<number | null> {
  try {
    const paths = instancePaths(root);
    const instance = readInstance(paths.instanceFile);
    if (instance === undefined) return null;
    const runtime = resolveRuntimeDir({
      root,
      instanceId: instance.instanceId,
      env: environment.env ?? process.env,
    });
    const token = readFileSync(controlTokenPath(runtime.dir), 'utf8').trim();
    const client = new IpcClient({
      socketPath: controlSocketPath(runtime.dir),
      token,
    });
    const status = (await client.status()) as {
      daemon?: { pid?: unknown };
    };
    const pid = status.daemon?.pid;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    // An unreachable or unreadable manager is not an error here: it is the
    // "nothing to be confused with" case.
    return null;
  }
}

async function controlManager(
  operation: 'start' | 'stop',
  root: string,
  environment: StartupEnvironment,
  io: CliIo,
  json: boolean,
): Promise<number> {
  try {
    const instance = readInstance(instancePaths(root).instanceFile);
    if (instance === undefined) {
      throw new IpcClientError(
        'daemon_unavailable',
        `no managed instance at ${root}; run an explicit setup first`,
      );
    }
    if (instance.backend === 'external') {
      throw Object.assign(
        new Error(
          operation === 'start'
            ? `manager and core start together through clashtui service run --instance=${root}`
            : 'the external launcher owns manager and core together; send SIGTERM to its configured startup entry',
        ),
        { code: 'manager_not_managed' },
      );
    }
    // A unit that is inactive (or was never created) stops successfully without
    // touching a manager that was started by hand — the command used to print
    // "stopped" while the socket kept serving. Only act when the backend owns
    // the process that is actually serving.
    const serving = await servingManagerPid(root, environment);
    if (serving !== null) {
      const readMainPid: NonNullable<StartupEnvironment['managerMainPid']> =
        environment.managerMainPid ??
        (async ({ instance: target }) => {
          if (target.backend === 'external') return null;
          return new BackgroundService({
            backend: target.backend,
            serviceName: target.services.manager,
          }).mainPid();
        });
      const unitPid = await readMainPid({ instance }).catch(() => null);
      if (unitPid !== serving) {
        // Local condition, not an IPC error: the unit and the serving process
        // simply disagree about who owns the manager.
        const ownership = `the manager serving ${root} is pid ${String(serving)}, but ${instance.services.manager} reports MainPID ${unitPid === null ? '0 (not running)' : String(unitPid)}`;
        const consequence =
          operation === 'stop'
            ? ` stopping the unit would leave that process running. Stop pid ${String(serving)} directly, or run the manager as the unit first.`
            : ` starting the unit would run a second manager next to it. It is already serving as pid ${String(serving)}.`;
        throw Object.assign(new Error(ownership + ';' + consequence), {
          code: 'manager_not_managed',
        });
      }
    }
    const control: NonNullable<StartupEnvironment['managerControl']> =
      environment.managerControl ??
      (async ({ instance: target, operation: action }) => {
        if (target.backend === 'external') {
          throw new Error('the external instance uses clashtui service run');
        }
        await new BackgroundService({
          backend: target.backend,
          serviceName: target.services.manager,
        }).control(action);
      });
    await control({ instance, operation });
    const data = {
      manager: instance.services.manager,
      operation,
      state: operation === 'start' ? 'started' : 'stopped',
      core: 'untouched',
      supervised: serving === null ? 'none-was-serving' : `pid ${String(serving)}`,
    };
    if (json) {
      io.stdout(
        `${JSON.stringify({ schemaVersion: 1, ok: true, data }, null, 2)}\n`,
      );
    } else {
      io.stdout(`${data.manager}: ${data.state} (the core is untouched)\n`);
    }
    return 0;
  } catch (error) {
    const code =
      typeof (error as { code?: unknown }).code === 'string'
        ? ((error as { code: string }).code)
        : error instanceof IpcClientError
          ? error.code
          : 'service_failed';
    const message = error instanceof Error ? error.message : String(error);
    if (json) {
      io.stdout(
        `${JSON.stringify({ schemaVersion: 1, ok: false, error: { code, message } }, null, 2)}\n`,
      );
    }
    io.stderr(`Error: ${message}\n`);
    return errorCodeExits(code);
  }
}

export async function runV2(
  invocation: Invocation,
  io: CliIo,
  environment: StartupEnvironment,
): Promise<number> {
  const env = environment.env ?? process.env;
  const values = mergedValues(invocation);
  const json = values.get('json') === true;
  const rootValue = values.get('instance');
  const root =
    typeof rootValue === 'string' && rootValue !== ''
      ? rootValue
      : env['CLASHTUI_INSTANCE'];
  if (root === undefined || root === '') {
    io.stderr(
      'Error: a v2 command needs --instance=<DIR> or CLASHTUI_INSTANCE\n',
    );
    return 2;
  }
  const action = invocation.command.action;
  if (action === 'v2.service.run') {
    try {
      const instance = readInstance(instancePaths(root).instanceFile);
      if (instance === undefined) {
        throw new IpcClientError(
          'daemon_unavailable',
          `no managed instance at ${root}; run an explicit setup first`,
        );
      }
      if (instance.backend !== 'external') {
        throw new IpcClientError(
          'invalid_request',
          `this instance uses ${instance.backend}; use its native service manager`,
        );
      }
      await runForegroundLauncher(root, {
        env: { ...process.env, ...env },
      });
      io.stdout('foreground manager and Mihomo stopped\n');
      return 0;
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : error instanceof IpcClientError
          ? error.code
          : 'service_failed';
      const message = error instanceof Error ? error.message : String(error);
      if (json) {
        io.stdout(`${JSON.stringify({ schemaVersion: 1, ok: false, error: { code, message } }, null, 2)}\n`);
      }
      io.stderr(`Error: ${message}\n`);
      return errorCodeExits(code);
    }
  }
  if (action.startsWith('v2.service.')) {
    try {
      const instance = readInstance(instancePaths(root).instanceFile);
      if (instance === undefined) {
        throw new IpcClientError(
          'daemon_unavailable',
          `no managed instance at ${root}; run an explicit setup first`,
        );
      }
      if (instance.backend === 'external') {
        const operation = action.slice('v2.service.'.length);
        const data = operation === 'status'
          ? foregroundServiceStatus(root)
          : await new ForegroundManagedService(root).control(operation);
        if (json) {
          io.stdout(`${JSON.stringify({ schemaVersion: 1, ok: true, data }, null, 2)}\n`);
        } else {
          io.stdout(`${typeof data === 'object' && data !== null && 'stdout' in data ? data.stdout : JSON.stringify(data)}\n`);
        }
        return 0;
      }
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : error instanceof IpcClientError
          ? error.code
          : 'service_failed';
      const message = error instanceof Error ? error.message : String(error);
      if (json) {
        io.stdout(`${JSON.stringify({ schemaVersion: 1, ok: false, error: { code, message } }, null, 2)}\n`);
      }
      io.stderr(`Error: ${message}\n`);
      return errorCodeExits(code);
    }
  }
  // The manager cannot start or stop itself over its own control socket, so
  // these two verbs are local service actions rather than IPC requests.
  const command = action;
  if (command === 'v2.daemon.start' || command === 'v2.daemon.stop') {
    return await controlManager(
      command === 'v2.daemon.start' ? 'start' : 'stop',
      root,
      environment,
      io,
      json,
    );
  }
  let client: IpcClient;
  try {
    const paths = instancePaths(root);
    const instance = readInstance(paths.instanceFile);
    if (instance === undefined) {
      throw new IpcClientError(
        'daemon_unavailable',
        `no managed instance at ${root}; run an explicit setup first`,
      );
    }
    const runtime = resolveRuntimeDir({
      root,
      instanceId: instance.instanceId,
      env,
    });
    const token = readFileSync(controlTokenPath(runtime.dir), 'utf8').trim();
    client = new IpcClient({
      socketPath: controlSocketPath(runtime.dir),
      token,
    });
  } catch (error) {
    const code = error instanceof IpcClientError ? error.code : 'daemon_unavailable';
    const message = error instanceof Error ? error.message : String(error);
    if (json) {
      io.stdout(`${JSON.stringify({ schemaVersion: 1, ok: false, error: { code, message } }, null, 2)}\n`);
    }
    io.stderr(`Error: ${message}\n`);
    return errorCodeExits(code);
  }

  try {
    // Protocol and capability negotiation happens once, before any command:
    // a mismatched daemon is rejected instead of half-understood.
    const handshake = await client.handshake();
    const capabilities = new Set(handshake.capabilities);
    const action = invocation.command.action;
    let data: unknown;
    if (action === 'v2.status') {
      data = await client.status();
    } else if (action === 'v2.daemon.status') {
      data = handshake;
    } else if (action === 'v2.operations.list') {
      const limit = values.get('limit');
      data = await client.listOperations(
        typeof limit === 'string' ? { limit: Number(limit) } : {},
      );
    } else if (
      action === 'v2.operations.show' ||
      action === 'v2.operations.wait' ||
      action === 'v2.operations.cancel'
    ) {
      const id = values.get('id');
      if (typeof id !== 'string' || id === '') {
        throw new IpcClientError('invalid_request', 'this command requires --id');
      }
      if (action === 'v2.operations.cancel') {
        data = await client.cancelOperation(id);
      } else if (action === 'v2.operations.wait') {
        data = await client.waitOperation(id);
      } else {
        data = await client.getOperation(id);
      }
    } else {
      const request = appRequest(action, values);
      if (request === null) {
        throw new IpcClientError(
          'invalid_request',
          `no IPC route mapping for ${invocation.command.binPath}`,
        );
      }
      let [path, query] = request.path.split('?');
      let body = request.body;
      if (request.expectsRevision === true) {
        // A late edit must be rejected, not applied on top of a newer state.
        const status = (await client.status()) as {
          state?: { revision?: number };
        };
        const revision = status.state?.revision;
        if (typeof revision !== 'number') {
          throw new IpcClientError('invalid_response', 'status has no state revision');
        }
        if (request.method === 'DELETE') {
          // `query` never carries the leading "?" (the URL builder below adds
          // it). Prepending another one produced "…/schedule??expectedRevision=7",
          // which the daemon parsed as a parameter named "?expectedRevision",
          // so every DELETE edit was rejected for a missing revision.
          const base = query === undefined || query === '' ? '' : `${query}&`;
          query = `${base}expectedRevision=${String(revision)}`;
        } else {
          body = {
            ...(typeof body === 'object' && body !== null ? body : {}),
            expectedRevision: revision,
          };
        }
      }
      data = await client.request(
        request.method,
        `/v1/app${path}${query === undefined ? '' : `?${query}`}`,
        body,
      );
    }
    if (json) {
      io.stdout(
        `${JSON.stringify({ schemaVersion: 1, ok: true, data }, null, 2)}\n`,
      );
    } else {
      // The preview verdict is printed by the same renderer the TUI dialog
      // uses, so the two cannot describe the same payload differently.
      io.stdout(
        action === 'v2.override.preview' ? `${overridePreviewText(data)}\n` : summary(data),
      );
    }
    return outcomeExit(data);
  } catch (error) {
    const code = error instanceof IpcClientError ? error.code : 'internal_error';
    const message = error instanceof Error ? error.message : String(error);
    if (json) {
      io.stdout(
        `${JSON.stringify({ schemaVersion: 1, ok: false, error: { code, message } }, null, 2)}\n`,
      );
    }
    io.stderr(`Error: ${message}\n`);
    return errorCodeExits(code);
  }
}
