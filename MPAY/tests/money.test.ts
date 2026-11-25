import { test } from 'node:test';
import assert from 'node:assert/strict';
import { minor, convert, display } from '../lib/money';

test('currency amounts parse as exact minor units', () => {
  assert.equal(minor('1234567890.09', 'AUD'), 123456789009n);
  assert.equal(minor('15', 'VUV'), 15n);
  assert.equal(minor('0.1', 'EUR'), 10n);
  assert.equal(display('-4005', 'USD'), '−40.05');
  assert.equal(display('82450', 'VUV'), '82,450');
});

test('amounts reject fractional vatu, zero, exponent notation and overprecision', () => {
  for (const value of ['0', '-1', '1.20', '1e2', '12345678901'])
    assert.throws(() => minor(value, 'VUV'));
  assert.throws(() => minor('0.001', 'USD'));
});

test('FX quotes use integer rates and round down at the target unit', () => {
  assert.equal(convert(6000n, 'VUV', 'AUD'), 7692n);
  assert.equal(convert(100n, 'USD', 'VUV'), 119n);
  assert.equal(convert(1n, 'AUD', 'VUV'), 0n);
});
