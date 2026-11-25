export const currencies = ['VUV', 'AUD', 'USD', 'EUR'] as const;
export type Currency = (typeof currencies)[number];
export const digits = { VUV: 0, AUD: 2, USD: 2, EUR: 2 };
const vatu = { VUV: 100n, AUD: 7800n, USD: 11900n, EUR: 12900n };

export function minor(value: string, currency: Currency): bigint {
  const scale = digits[currency];
  if (
    !new RegExp(
      scale ? `^\\d{1,10}(\\.\\d{1,${scale}})?$` : '^\\d{1,10}$',
    ).test(value)
  ) {
    throw new Error(
      'Enter an amount with the correct number of decimal places.',
    );
  }
  const [whole, fraction = ''] = value.split('.');
  const result = BigInt(whole + fraction.padEnd(scale, '0'));
  if (result <= 0n) throw new Error('Enter a positive amount.');
  return result;
}

export function convert(value: bigint, from: Currency, to: Currency): bigint {
  return (
    (value * vatu[from] * 10n ** BigInt(digits[to])) /
    (vatu[to] * 10n ** BigInt(digits[from]))
  );
}

export function display(value: string, currency: Currency): string {
  const amount = BigInt(value);
  const scale = 10n ** BigInt(digits[currency]);
  const absolute = amount < 0n ? -amount : amount;
  const fraction = digits[currency]
    ? '.' + (absolute % scale).toString().padStart(digits[currency], '0')
    : '';
  return (
    (amount < 0n ? '−' : '') +
    (absolute / scale).toLocaleString('en-US') +
    fraction
  );
}
