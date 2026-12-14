const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = (prefix = 'rexio-test-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// Deterministic stand-in for Electron's safeStorage.
function fakeSafeStorage({ available = true, backend = 'gnome_libsecret' } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
    decryptString: (b) => {
      const t = b.toString();
      if (!t.startsWith('enc:')) throw new Error('cannot decrypt');
      return Buffer.from(t.slice(4), 'base64').toString();
    },
  };
}

const COOKIE = `_|WARNING:-DO-NOT-SHARE-THIS.--${'x'.repeat(60)}`;
const account = (over = {}) => ({ userId: 1001, username: 'alice', displayName: 'Alice', cookie: COOKIE, ...over });

const quietLog = { error() {}, info() {} };

module.exports = { tmpDir, fakeSafeStorage, COOKIE, account, quietLog };
