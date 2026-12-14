const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const courtsConfig = require('../lib/courtsConfig');
const { authenticate, authFetch } = require('../lib/scvcc/auth');

describe('SCVCC auth', () => {
  const originalFetch = global.fetch;
  const originalGetCourtConfig = courtsConfig.getCourtConfig;
  const originalGetSystemConfig = courtsConfig.getSystemConfig;

  afterEach(() => {
    global.fetch = originalFetch;
    courtsConfig.getCourtConfig = originalGetCourtConfig;
    courtsConfig.getSystemConfig = originalGetSystemConfig;
  });

  it('sends rm and useRm fields in loginStep2 and preserves full cookie values with =', async () => {
    courtsConfig.getCourtConfig = () => ({
      name: 'SCVCC',
      host: 'https://mock.scvcc.test',
      username: 'testuser',
      password: 'testpassword'
    });
    courtsConfig.getSystemConfig = () => ({ host: 'https://mock.scvcc.test' });

    const seenRequests = [];
    global.fetch = async (url, options = {}) => {
      seenRequests.push({ url: String(url), options });
      const u = String(url);

      if (u.endsWith('/member-login')) {
        return {
          ok: true,
          status: 200,
          url: u,
          headers: {
            getSetCookie: () => ['ASP.NET_SessionId=sess123; path=/', 'CEAuth=abc==; path=/']
          },
          text: async () => ''
        };
      }

      if (u.includes('/loginStep1')) {
        return {
          ok: true,
          status: 200,
          url: u,
          headers: { getSetCookie: () => [] },
          json: async () => ({ d: JSON.stringify([{ key: 'TESTKEY123', cip: '1.2.3.4' }]) })
        };
      }

      if (u.includes('/loginStep2')) {
        const payload = JSON.parse(options.body);
        assert.equal(typeof payload.id, 'string');
        assert.equal(typeof payload.pw, 'string');
        assert.equal(typeof payload.cip, 'string');
        assert.equal(payload.url, '');
        assert.equal(payload.rm, '0');
        assert.equal(payload.useRm, '0');
        assert.match(options.headers.Cookie, /CEAuth=abc==/);

        return {
          ok: true,
          status: 200,
          url: u,
          headers: { getSetCookie: () => [] },
          json: async () => ({ d: JSON.stringify([{ token: 'tok_xyz_123' }]) })
        };
      }

      if (u.includes('/default.aspx?login=true')) {
        return {
          ok: true,
          status: 302,
          url: u,
          headers: { getSetCookie: () => ['.ASPXAUTH=cookieVal==; path=/'] }
        };
      }

      if (u.includes('/Default.aspx?p=DynamicModule')) {
        assert.match(options.headers.Cookie, /\.ASPXAUTH=cookieVal==/);
        const html = '<html><body>Court 1 Booking Grid</body></html>';
        return {
          ok: true,
          status: 200,
          url: u,
          headers: { getSetCookie: () => [] },
          clone: () => ({ text: async () => html }),
          text: async () => html
        };
      }

      throw new Error(`Unexpected fetch URL: ${u}`);
    };

    const authRes = await authenticate(true, 'SCVCC');
    assert.equal(authRes.success, true);
    assert.equal(authRes.token, 'tok_xyz_123');

    const pageRes = await authFetch('https://mock.scvcc.test/Default.aspx?p=DynamicModule&pageid=181', {}, 0, 'SCVCC');
    assert.equal(pageRes.status, 200);
    assert.match(await pageRes.text(), /Court 1 Booking Grid/);
    assert.ok(seenRequests.some((r) => r.url.includes('/loginStep2')));
  });
});
