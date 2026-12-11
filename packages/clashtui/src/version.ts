/**
 * Package version metadata.
 *
 * `PKG_VERSION` mirrors package.json. `FULL_VERSION` additionally carries the
 * git revision and dirty marker, stamped at build time by
 * `scripts/gen-version.mjs`.
 */

import { BUILD_VERSION } from './generated/build-info.js';

/** Package name. */
export const PKG_NAME = 'clashtui';

/** Package version. */
export const PKG_VERSION = '1.0.1';

/** Repository URL, used in CLI help footers. */
export const PKG_REPOSITORY = 'https://github.com/She1ry/clashtui';

/** Full version string: `<pkg>-<git-short-sha>[-dirty]` or `<pkg>`. */
export const FULL_VERSION = BUILD_VERSION;
