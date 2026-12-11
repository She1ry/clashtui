/**
 * Terminal lifecycle adapter for the Ink TUI.
 *
 * Ink does not own the alternate screen and does not restore raw mode on
 * SIGTERM, so this adapter writes the alt-screen enter/leave sequences and
 * installs signal/exit handlers. Restoration is idempotent and always calls
 * the Ink instance cleanup first.
 */

const ALT_SCREEN_ON = '\u001B[?1049h';
const ALT_SCREEN_OFF = '\u001B[?1049l';
const CURSOR_SHOW = '\u001B[?25h';

export interface RestorableInstance {
  cleanup(): void;
}

export interface TerminalLifecycleOptions {
  readonly write?: (text: string) => void;
  readonly exit?: (code: number) => never;
  readonly onSignal?: (signal: NodeJS.Signals, handler: () => void) => void;
  readonly offSignal?: (signal: NodeJS.Signals, handler: () => void) => void;
  readonly onExit?: (handler: () => void) => void;
  readonly offExit?: (handler: () => void) => void;
}

export class TerminalLifecycle {
  private readonly write: (text: string) => void;
  private readonly exit: (code: number) => never;
  private readonly onSignal: (signal: NodeJS.Signals, handler: () => void) => void;
  private readonly offSignal: (signal: NodeJS.Signals, handler: () => void) => void;
  private readonly onExit: (handler: () => void) => void;
  private readonly offExit: (handler: () => void) => void;
  private instance: RestorableInstance | undefined;
  private restored = false;
  private readonly handlers = new Map<NodeJS.Signals, () => void>();
  private exitHandler: (() => void) | undefined;

  constructor(options: TerminalLifecycleOptions = {}) {
    this.write = options.write ?? ((text) => process.stdout.write(text));
    this.exit = options.exit ?? ((code) => process.exit(code));
    this.onSignal =
      options.onSignal ??
      ((signal, handler) => {
        process.on(signal, handler);
      });
    this.offSignal =
      options.offSignal ??
      ((signal, handler) => {
        process.off(signal, handler);
      });
    this.onExit =
      options.onExit ??
      ((handler) => {
        process.on('exit', handler);
      });
    this.offExit =
      options.offExit ??
      ((handler) => {
        process.off('exit', handler);
      });
  }

  enter(): void {
    this.write(ALT_SCREEN_ON);
  }

  attach(instance: RestorableInstance): void {
    this.instance = instance;
  }

  installSignals(): void {
    for (const [signal, code] of [
      ['SIGINT', 130],
      ['SIGTERM', 143],
    ] as const) {
      const handler = (): void => {
        this.restore();
        this.exit(code);
      };
      this.handlers.set(signal, handler);
      this.onSignal(signal, handler);
    }
    this.exitHandler = () => this.restore();
    this.onExit(this.exitHandler);
  }

  /** Restore the terminal exactly once. */
  restore(): void {
    if (this.restored) return;
    this.restored = true;
    try {
      this.instance?.cleanup();
    } catch {
      // Best effort during teardown.
    }
    this.write(CURSOR_SHOW + ALT_SCREEN_OFF);
  }

  /** Remove process listeners after a normal exit. */
  dispose(): void {
    for (const [signal, handler] of this.handlers) {
      this.offSignal(signal, handler);
    }
    this.handlers.clear();
    if (this.exitHandler !== undefined) {
      this.offExit(this.exitHandler);
      this.exitHandler = undefined;
    }
  }
}

export const TERMINAL_SEQUENCES = {
  altScreenOn: ALT_SCREEN_ON,
  altScreenOff: ALT_SCREEN_OFF,
  cursorShow: CURSOR_SHOW,
} as const;
