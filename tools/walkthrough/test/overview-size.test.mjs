import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kbitPerSecond, overviewTargetBytes, twoPassKbps } from '../overview-size.mjs';

test('overviewTargetBytes is undefined without the flag', () => {
  assert.equal(overviewTargetBytes(undefined), undefined);
});

test('overviewTargetBytes rejects tiny values and accepts the 1 MiB minimum', () => {
  for (const bad of ['0.5', '0.99', '0.000001']) {
    assert.throws(() => overviewTargetBytes(bad), /at least 1/);
  }
  assert.equal(overviewTargetBytes('1'), 1_048_576);
  assert.equal(overviewTargetBytes('1.0'), 1_048_576);
});

test('overviewTargetBytes converts MiB to whole bytes', () => {
  assert.equal(overviewTargetBytes('9'), 9_437_184);
  assert.equal(overviewTargetBytes('1.5'), 1_572_864);
  assert.equal(overviewTargetBytes('9.4'), Math.floor(9.4 * 1024 * 1024));
});

test('overviewTargetBytes rejects anything but a plain decimal of at least 1 MiB', () => {
  for (const bad of [
    '',
    ' ',
    '0',
    '-3',
    'abc',
    '9MiB',
    'Infinity',
    'NaN',
    '1e-9',
    '1e3',
    '0x10',
    '+9',
    '.5',
    '9.',
  ]) {
    assert.throws(
      () => overviewTargetBytes(bad),
      /--overview-max-mib must be a positive decimal number/
    );
  }
});

test('kbitPerSecond is bits over milliseconds', () => {
  assert.equal(kbitPerSecond(1_000_000, 8000), 1000);
});

test('twoPassKbps aims at the target, then scales a miss down with a margin', () => {
  // 9 MiB over six minutes: about 200 kbit/s (the README rounds it).
  const first = twoPassKbps({ targetBytes: 9 * 1024 * 1024, durationMs: 360_000 });
  assert.equal(first, 209);
  const next = twoPassKbps({
    targetBytes: 1000,
    durationMs: 1,
    lastKbps: 200,
    lastBytes: 1100,
  });
  assert.equal(next, Math.floor((200 * 1000 * 0.97) / 1100));
  assert.ok(next < 200);
});
