/**
 * Explicit OSC 52 copy adapter (task 4.6).
 *
 * A terminal clipboard write is a side effect, so it only ever happens when the
 * user activates `Copy` on a detail. Two facts shape the contract:
 *
 * 1. OSC 52 has no acknowledgement. The result is therefore `unknown`, never
 *    `copied`; the dialog keeps the scrollable body and says so.
 * 2. The payload is bounded. A large or sensitive diagnostic is not truncated
 *    silently: `too_large` keeps the text on screen and asks for a narrower
 *    selection.
 */

export const OSC52_MAX_BYTES = 4096;

export type CopyOutcome =
  /** The sequence was written; the terminal may ignore it. */
  | 'unknown'
  /** No usable TTY, so nothing was written. */
  | 'unavailable'
  /** The payload exceeds the bound; nothing was written. */
  | 'too_large'
  /** The caller asked for a masked (sensitive) payload. */
  | 'sensitive';

export interface CopyResult {
  readonly outcome: CopyOutcome;
  readonly bytes: number;
  readonly message: string;
}

/** Encode text for OSC 52 (base64 of UTF-8). Pure and side-effect free. */
export function osc52Payload(text: string): { readonly payload: string; readonly bytes: number } {
  const bytes = Buffer.byteLength(text, 'utf8');
  return { payload: Buffer.from(text, 'utf8').toString('base64'), bytes };
}

/** The raw escape sequence, or `null` when the bound is exceeded. */
export function osc52Sequence(
  text: string,
  options: { readonly maxBytes?: number } = {},
): { readonly sequence: string; readonly bytes: number } | null {
  const limit = options.maxBytes ?? OSC52_MAX_BYTES;
  const { payload, bytes } = osc52Payload(text);
  if (bytes > limit) return null;
  return { sequence: `\u001b]52;c;${payload}\u0007`, bytes };
}

/**
 * Write the sequence once. `isTty:false` is a hard "unavailable": a test, a
 * pipe or a CI run never receives an escape sequence.
 */
export function copyToTerminal(
  text: string,
  options: {
    readonly write: (sequence: string) => void;
    readonly isTty: boolean;
    readonly maxBytes?: number;
  },
): CopyResult {
  const limit = options.maxBytes ?? OSC52_MAX_BYTES;
  const { bytes } = osc52Payload(text);
  if (!options.isTty) {
    return { outcome: 'unavailable', bytes, message: 'no terminal clipboard available' };
  }
  const encoded = osc52Sequence(text, { maxBytes: limit });
  if (encoded === null) {
    return {
      outcome: 'too_large',
      bytes,
      message: `the detail is ${String(bytes)} bytes; copy is limited to ${String(limit)}`,
    };
  }
  options.write(encoded.sequence);
  return {
    outcome: 'unknown',
    bytes,
    message: 'copy sent; the terminal does not confirm it',
  };
}

/**
 * Bounded, explicitly-copied detail model. The dialog shows `lines` and never
 * the raw payload; `sensitive` marks a diagnostic the user should not paste in
 * public.
 */
export interface DetailsModel {
  readonly title: string;
  readonly lines: readonly string[];
  readonly sensitive: boolean;
  readonly truncatedFrom: number | null;
}

export function detailsModel(input: {
  readonly title: string;
  readonly text: string;
  readonly sensitive?: boolean;
  readonly maxLines?: number;
}): DetailsModel {
  const maxLines = input.maxLines ?? 200;
  const all = input.text.split('\n');
  return {
    title: input.title,
    lines: all.slice(0, maxLines),
    sensitive: input.sensitive === true,
    truncatedFrom: all.length > maxLines ? all.length : null,
  };
}
