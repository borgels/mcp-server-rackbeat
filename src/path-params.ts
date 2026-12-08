/**
 * Guards for caller-supplied values that are interpolated into URL paths.
 *
 * encodeURIComponent() alone does not neutralise dot segments: `..` and `.`
 * are left untouched and are resolved by URL parsers, which lets a value
 * escape the intended resource path. Encoded separators/dots are rejected as
 * well so they cannot be decoded into traversal sequences further downstream.
 */
const FORBIDDEN_CHARS = /[/\\?#]/;
const ENCODED_TRAVERSAL = /%2e|%2f|%5c/i;

export class InvalidPathParamError extends Error {
  constructor(name: string) {
    super(`Invalid ${name}: must be a single non-empty path segment without '/', '\\', '?', '#', or dot segments.`);
    this.name = 'InvalidPathParamError';
  }
}

export function assertSafePathParam(value: unknown, name = 'path parameter'): string {
  const text = typeof value === 'number' || typeof value === 'bigint' ? String(value) : value;
  if (typeof text !== 'string') {
    throw new InvalidPathParamError(name);
  }
  if (
    text.trim() === '' ||
    text === '.' ||
    text === '..' ||
    FORBIDDEN_CHARS.test(text) ||
    ENCODED_TRAVERSAL.test(text)
  ) {
    throw new InvalidPathParamError(name);
  }
  return text;
}

/** Validate a caller-supplied path segment and percent-encode it. */
export function encodePathParam(value: unknown, name = 'path parameter'): string {
  return encodeURIComponent(assertSafePathParam(value, name));
}

/**
 * A record number as a path segment of the Rackbeat API, encoded twice, as Rackbeat asks for numbers that may hold
 * `/`, `?`, `+` or spaces (developer.rackbeat.com, "Double URL Encoding advised for Product Numbers": `ABC/123+DEF`
 * is sent as `ABC%252F123%252BDEF`). A number of letters, digits, `-`, `_` and `.` is the same either way. Encoded
 * twice, no character of the value can act as a separator or a dot segment, also after one decoding on the way; only
 * an empty value, `.`, `..` and control characters are refused.
 */
export function encodeNumberSegment(value: unknown, name = 'path parameter'): string {
  const text = typeof value === 'number' || typeof value === 'bigint' ? String(value) : value;
  if (typeof text !== 'string' || text.trim() === '' || text === '.' || text === '..' || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new InvalidPathParamError(name);
  }
  return encodeURIComponent(encodeURIComponent(text));
}
