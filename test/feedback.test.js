import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanFeedback, MESSAGE_MAX } from '../server/lib/feedback.js';

describe('cleanFeedback', () => {
  it('keeps a normal bug report', () => {
    assert.deepEqual(cleanFeedback({ kind: 'bug', message: '  Tailor my CV keeps loading \r\n on BIM jobs ', page: 'jobs' }), {
      kind: 'bug',
      message: 'Tailor my CV keeps loading \n on BIM jobs',
      page: 'jobs',
    });
  });

  it('turns an unknown kind into other and drops a page that is not an app page', () => {
    const out = cleanFeedback({ kind: 'admin', message: 'hello there', page: 'https://evil.example/<script>' });
    assert.equal(out.kind, 'other');
    assert.equal(out.page, null);
  });

  it('refuses empty and over-long messages', () => {
    assert.ok(cleanFeedback({ kind: 'idea', message: '  ' }).error);
    assert.ok(cleanFeedback({ message: 'x'.repeat(MESSAGE_MAX + 1) }).error);
    assert.ok(!cleanFeedback({ message: 'x'.repeat(MESSAGE_MAX) }).error);
  });

  it('strips control characters but keeps line breaks and tabs', () => {
    assert.equal(cleanFeedback({ message: 'a\u0000b\u0007c\n\td' }).message, 'abc\n\td');
  });
});
