import { describe, expect, it, vi } from 'vitest';
import { answeredError, fileNameFrom, isPublicAddress, pageText, publicFetch } from './import';

describe('the fetch guard', () => {
  it('knows public addresses from private ones', () => {
    for (const ok of ['93.184.216.34', '2606:2800:220:1::1'])
      expect(isPublicAddress(ok)).toBe(true);
    for (const no of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::7f00:1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::1',
      '2001:0:4136:e378::1',
      'metadata.google.internal',
    ]) {
      expect(isPublicAddress(no)).toBe(false);
    }
  });

  it('refuses other schemes and private hosts before fetching', async () => {
    await expect(publicFetch('file:///etc/passwd')).rejects.toThrow('only http and https');
    await expect(publicFetch('http://169.254.169.254/computeMetadata/v1/')).rejects.toThrow(
      'not a public address',
    );
    await expect(publicFetch('http://[::1]:8080/')).rejects.toThrow('not a public address');
    await expect(publicFetch('http://localhost/')).rejects.toThrow('not a public address');
  });
});

describe('the fetch guard on redirects', () => {
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

  it('checks every hop: a private host, another scheme, too many hops', async () => {
    const fetchMock = vi.fn(async () => redirect('http://169.254.169.254/latest'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(publicFetch('http://93.184.216.34/a')).rejects.toThrow('not a public address');
      expect(fetchMock).toHaveBeenCalledOnce();
      fetchMock.mockImplementation(async () => redirect('file:///etc/passwd'));
      await expect(publicFetch('http://93.184.216.34/a')).rejects.toThrow('only http and https');
      fetchMock.mockImplementation(async () => redirect('http://93.184.216.34/again'));
      await expect(publicFetch('http://93.184.216.34/a')).rejects.toThrow('too many redirects');
      expect(fetchMock).toHaveBeenCalledTimes(1 + 1 + 6);
      fetchMock.mockImplementation(
        async () => new Response('<title>Hi</title>', { headers: { 'content-type': 'text/html' } }),
      );
      const page = await publicFetch('http://93.184.216.34/a');
      expect(new TextDecoder().decode(page.bytes)).toBe('<title>Hi</title>');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a site that refuses (2026-11-14)', () => {
  it('says the site will not be read, keeping the status, and other failures as they were', () => {
    for (const status of [401, 402, 403, 429, 451]) {
      expect(answeredError(status).message).toBe(
        `this site does not let Mossgoblin read its pages (it answered ${status})`,
      );
    }
    expect(answeredError(404).message).toBe('the page answered 404');
    expect(answeredError(500).message).toBe('the page answered 500');
  });

  it('is what a fetch answered 402 throws', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<p>License required</p>', { status: 402 })),
    );
    try {
      await expect(publicFetch('http://93.184.216.34/a')).rejects.toThrow(
        'this site does not let Mossgoblin read its pages (it answered 402)',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('names and text', () => {
  it('names a PDF from its URL', () => {
    expect(fileNameFrom('https://x.test/a/b/Paper%20One.PDF')).toBe('Paper-One.PDF');
    expect(fileNameFrom('https://x.test/download?id=3')).toBe('download.pdf');
    expect(fileNameFrom('https://x.test/')).toBe('document.pdf');
  });

  it('reads entities and keeps lines', () => {
    expect(pageText('<p>a &lt;b&gt; &#233;&#x00e9;</p><li>c</li>').text).toBe('a <b> éé\nc');
  });
});
