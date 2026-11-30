import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { bareDomainRedirect } from '../../src/lib/hosts.js';

describe('bareDomainRedirect', () => {
  it('sends www to the bare domain, keeping path, query and scheme', () => {
    assert.equal(
      bareDomainRedirect(new URL('https://www.example.com/admin/?x=1#rules')),
      'https://example.com/admin/?x=1#rules',
    );
    assert.equal(bareDomainRedirect(new URL('http://www.example.com:8787/api/state')), 'http://example.com:8787/api/state');
  });

  it('leaves every other host alone', () => {
    for (const address of ['https://example.com/', 'https://site.account.workers.dev/', 'http://127.0.0.1:8787/', 'https://wwwexample.com/']) {
      assert.equal(bareDomainRedirect(new URL(address)), null, address);
    }
  });
});
