import { describe, expect, it } from 'vitest';
import { assertSafePathParam, encodeNumberSegment, encodePathParam } from '../src/path-params.js';

describe('path param guard', () => {
  it.each(['', ' ', '.', '..', 'a/b', '../x', 'a\\b', '..\\x', 'a?b', 'a#b', '%2e%2e', '%2E', 'a%2fb', 'a%2Fb', '%5c'])(
    'rejects %j',
    value => {
      expect(() => assertSafePathParam(value, 'id')).toThrow(/Invalid id/);
    },
  );

  it('rejects non-string values', () => {
    expect(() => assertSafePathParam(undefined)).toThrow();
    expect(() => assertSafePathParam({})).toThrow();
  });

  it('accepts ordinary ids and encodes them', () => {
    expect(encodePathParam('abc-123_X')).toBe('abc-123_X');
    expect(encodePathParam(42)).toBe('42');
    expect(encodePathParam('a b:c')).toBe('a%20b%3Ac');
    expect(encodePathParam('...')).toBe('...');
  });
});

describe('record numbers in a Rackbeat path', () => {
  it('encodes them twice, as Rackbeat asks for item numbers', () => {
    expect(encodeNumberSegment('ABC/123+DEF')).toBe('ABC%252F123%252BDEF');
    expect(encodeNumberSegment('Bolt 10 mm')).toBe('Bolt%252010%2520mm');
    expect(encodeNumberSegment('A?B#C%D\\E')).toBe('A%253FB%2523C%2525D%255CE');
    expect(encodeNumberSegment('1001')).toBe('1001');
    expect(encodeNumberSegment(42)).toBe('42');
    expect(encodeNumberSegment('a-b_c.d')).toBe('a-b_c.d');
  });

  it('leaves no separator or dot segment, also after one decoding', () => {
    for (const value of ['../x', '..%2f..', 'a/../b', '%2e%2e', '/']) {
      const once = decodeURIComponent(encodeNumberSegment(value));
      expect(once, value).not.toMatch(/[/\\?#]/);
      expect(once, value).not.toMatch(/^\.{1,2}$/);
    }
  });

  it.each(['', ' ', '.', '..', 'a\u0000b', 'a\nb'])('refuses %j', value => {
    expect(() => encodeNumberSegment(value, 'number')).toThrow(/Invalid number/);
  });
});
