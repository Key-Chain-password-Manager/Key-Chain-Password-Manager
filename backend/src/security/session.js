const crypto = require('node:crypto');

// Session tokens and unwrapped data keys live only in this process's memory.
// Restarting the backend means the vault starts locked again.
const sessions = new Map();

function createSession(dataKey) {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, {
    key: Buffer.from(dataKey),
    createdAt: Date.now(),
  });
  return token;
}

function getSessionKey(token) {
  const session = sessions.get(token);
  return session ? Buffer.from(session.key) : null;
}

/**
 * The desktop app keeps a single unlocked session at a time. Extension
 * requests pair with that session's key so they never see the session token
 * itself and cannot decrypt anything once the vault is locked.
 */
function getActiveSessionKey() {
  let latest = null;
  for (const session of sessions.values()) latest = session;
  return latest ? Buffer.from(latest.key) : null;
}

function deleteSession(token) {
  const session = sessions.get(token);
  if (session) session.key.fill(0);
  return sessions.delete(token);
}

function clearSessions() {
  for (const session of sessions.values()) session.key.fill(0);
  sessions.clear();
}

module.exports = {
  createSession,
  getSessionKey,
  getActiveSessionKey,
  deleteSession,
  clearSessions,
};
