export function currencyForTimeZone(timeZone: string): string {
  if (timeZone.startsWith('Asia/Kolkata') || timeZone.startsWith('Asia/Calcutta')) return 'INR';
  if (timeZone.startsWith('Europe/London')) return 'GBP';
  if (timeZone.startsWith('Europe/')) return 'EUR';
  if (timeZone.startsWith('Australia/')) return 'AUD';
  return 'USD';
}

export function formatMoney(amount: number, timeZone = 'UTC'): string {
  const currency = currencyForTimeZone(timeZone);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(amount || 0);
  } catch {
    return `$${Math.round(amount || 0).toLocaleString()}`;
  }
}
