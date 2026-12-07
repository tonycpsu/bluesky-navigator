import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseCaptureColumns, chooseCapturePixelRatio } from '../../src/handlers/captureLayout.js';
import constants from '../../src/constants.js';

test('a short thread stays one column', () => {
  assert.equal(chooseCaptureColumns(400), 1);
  // Taller than wide, but two columns would be much wider than tall
  assert.equal(chooseCaptureColumns(900), 1);
});

test('a long thread wraps into enough columns to be roughly square', () => {
  assert.equal(chooseCaptureColumns(3000), 2);
  assert.equal(chooseCaptureColumns(5000), 3);
  assert.equal(chooseCaptureColumns(8000), 4);
});

test('never more than four columns', () => {
  assert.equal(chooseCaptureColumns(100000), 4);
});

test('the column count picks the image closest to square', () => {
  const frame = (n, h) => ({
    width: n * 600 + (n - 1) * 24 + 32,
    height: (h - 32) / n + 32,
  });
  for (const h of [500, 1200, 2000, 3500, 6000, 9000]) {
    const n = chooseCaptureColumns(h);
    const skew = (k) => {
      const { width, height } = frame(k, h);
      return Math.abs(Math.log(width / height));
    };
    for (let k = 1; k <= 4; k++) assert.ok(skew(n) <= skew(k), `height ${h}: ${n} vs ${k}`);
  }
});

test('the pixel ratio stays 2 when the canvas fits', () => {
  assert.equal(chooseCapturePixelRatio(600, 800), 2);
  assert.equal(chooseCapturePixelRatio(2504, 6000), 2);
});

test('the pixel ratio drops just enough to fit the longest side', () => {
  const ratio = chooseCapturePixelRatio(2504, 10000);
  assert.ok(ratio < 2 && ratio >= 1);
  assert.ok(10000 * ratio <= constants.CAPTURE_MAX_CANVAS_SIDE);
  assert.ok(10000 * (ratio + 0.02) > constants.CAPTURE_MAX_CANVAS_SIDE);
});

test('the canvas fits both the side and the total pixel limits', () => {
  for (const [w, h] of [
    [2504, 9000],
    [12000, 9000],
    [600, 16000],
  ]) {
    const ratio = chooseCapturePixelRatio(w, h);
    assert.ok(ratio < 2 && ratio >= 1, `${w}x${h}: ${ratio}`);
    assert.ok(Math.max(w, h) * ratio <= constants.CAPTURE_MAX_CANVAS_SIDE);
    assert.ok(w * ratio * h * ratio <= constants.CAPTURE_MAX_CANVAS_AREA);
  }
});

test('the pixel ratio never goes below 1', () => {
  assert.equal(chooseCapturePixelRatio(2504, 40000), 1);
});
