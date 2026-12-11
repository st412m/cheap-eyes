import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { readBody } from '../src/body.js';

function fakeReq(headers = {}) {
  const req = new PassThrough();
  req.headers = headers;
  return req;
}

test('readBody: a body within the limit is returned whole', async () => {
  const req = fakeReq();
  const p = readBody(req, { limit: 10 });
  req.end(Buffer.from('0123456789'));
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.body.toString(), '0123456789');
});

test('readBody: over the limit, within the drain budget → refused, the socket can stay', async () => {
  const req = fakeReq();
  const p = readBody(req, { limit: 10, drainBytes: 100 });
  req.end(Buffer.alloc(50));
  assert.deepEqual(await p, { ok: false, destroy: false });
});

test('readBody: past the drain budget → refused with destroy, no more is read', async () => {
  const req = fakeReq();
  const p = readBody(req, { limit: 10, drainBytes: 100 });
  req.write(Buffer.alloc(200));
  assert.deepEqual(await p, { ok: false, destroy: true });
  assert.equal(req.listenerCount('data'), 0);
});

test('readBody: the drain stops at the time budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const req = fakeReq();
  let result = null;
  const p = readBody(req, { limit: 10, drainBytes: 1000, drainMs: 5000 }).then((r) => (result = r));
  req.write(Buffer.alloc(20));
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(4999);
  await new Promise((r) => setImmediate(r));
  assert.equal(result, null, 'still draining before the budget is spent');
  t.mock.timers.tick(1);
  await p;
  assert.deepEqual(result, { ok: false, destroy: true });
});

test('readBody: Content-Length past limit + drain budget → refused before reading', async () => {
  const req = fakeReq({ 'content-length': '1000' });
  const r = await readBody(req, { limit: 10, drainBytes: 100 });
  assert.deepEqual(r, { ok: false, destroy: true });
  assert.equal(req.listenerCount('data'), 0);
});

test('readBody: an aborted request resolves as aborted', async () => {
  const req = fakeReq();
  const p = readBody(req, { limit: 10 });
  req.destroy(new Error('gone'));
  assert.deepEqual(await p, { ok: false, aborted: true });
});
