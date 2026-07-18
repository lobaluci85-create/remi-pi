// src/piauth.js — Verifies a Pi Network access token server-side.
// The client gets the token from Pi.authenticate(); we NEVER trust it
// blindly: we ask Pi's API who this token belongs to.

const PI_API = 'https://api.minepi.com/v2';

/**
 * @param {string} accessToken token from the Pi SDK on the client
 * @param {Function} [fetchImpl] injectable for tests
 * @returns {{uid: string, username: string}}
 */
async function verifyPiToken(accessToken, fetchImpl = globalThis.fetch) {
  if (!accessToken) throw new Error('Missing Pi access token');
  const res = await fetchImpl(`${PI_API}/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Pi auth rejected (${res.status})`);
  const me = await res.json();
  if (!me || !me.uid) throw new Error('Pi auth: malformed response');
  return { uid: me.uid, username: me.username || null };
}

module.exports = { verifyPiToken, PI_API };
