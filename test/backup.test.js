const test = require('node:test');
const assert = require('node:assert');
const backup = require('../src/backup');

test('export/import round-trips with the right passphrase', () => {
  const plain = JSON.stringify([{ userId: 1, cookie: 'abc' }]);
  const file = backup.encrypt('correct horse', plain);
  assert.strictEqual(backup.decrypt('correct horse', file), plain);
});

test('two exports of the same data differ (random salt/iv)', () => {
  assert.notStrictEqual(backup.encrypt('p', 'data'), backup.encrypt('p', 'data'));
});

test('wrong passphrase is reported as such', () => {
  const file = backup.encrypt('right', 'secret');
  assert.throws(() => backup.decrypt('wrong', file), (e) => e.code === 'WRONG_PASSPHRASE');
});

test('a tampered ciphertext fails authentication', () => {
  const obj = JSON.parse(backup.encrypt('p', 'secret data'));
  const raw = Buffer.from(obj.data, 'base64');
  raw[0] ^= 0xff;
  obj.data = raw.toString('base64');
  assert.throws(() => backup.decrypt('p', JSON.stringify(obj)), (e) => e.code === 'WRONG_PASSPHRASE');
});

test('files that are not Rexio backups are rejected with a distinct error', () => {
  for (const junk of ['not json', '{}', JSON.stringify({ v: 2, salt: 'a', iv: 'b', authTag: 'c', data: 'd' }), '[]', 'null']) {
    assert.throws(() => backup.decrypt('p', junk), (e) => e.code === 'NOT_A_BACKUP', junk);
  }
});

test('malformed crypto parameters do not crash', () => {
  const obj = JSON.parse(backup.encrypt('p', 'x'));
  obj.iv = Buffer.from('short').toString('base64');
  assert.throws(() => backup.decrypt('p', JSON.stringify(obj)), (e) => e.code === 'WRONG_PASSPHRASE');
});

test('an empty passphrase is refused both ways', () => {
  assert.throws(() => backup.encrypt('', 'x'));
  assert.throws(() => backup.decrypt('', backup.encrypt('p', 'x')), (e) => e.code === 'BAD_PASSPHRASE');
});
