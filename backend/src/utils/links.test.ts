import { describe, expect, it } from 'vitest';
import { splitLinks } from './links.js';

describe('splitLinks', () => {
  it('leaves text without addresses alone', () => {
    expect(splitLinks('Review the toolkit before Jan 7.')).toEqual([
      { text: 'Review the toolkit before Jan 7.' },
    ]);
  });

  it('finds http(s) and www addresses, keeping sentence punctuation outside', () => {
    expect(splitLinks('See https://example.org/toolkit. Also www.example.test/a?b=1, thanks')).toEqual([
      { text: 'See ' },
      { text: 'https://example.org/toolkit', href: 'https://example.org/toolkit' },
      { text: '. Also ' },
      { text: 'www.example.test/a?b=1', href: 'https://www.example.test/a?b=1' },
      { text: ', thanks' },
    ]);
  });

  it('keeps brackets an address opened, and drops one it did not', () => {
    expect(splitLinks('(see https://example.org/wiki/A_(B))')).toEqual([
      { text: '(see ' },
      { text: 'https://example.org/wiki/A_(B)', href: 'https://example.org/wiki/A_(B)' },
      { text: ')' },
    ]);
  });

  it('never links other schemes', () => {
    expect(splitLinks('javascript:alert(1) mailto:qi@example.test')).toEqual([
      { text: 'javascript:alert(1) mailto:qi@example.test' },
    ]);
  });
});
