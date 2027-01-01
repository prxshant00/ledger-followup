import {currencyForTimeZone} from '../../shared/currency';
export {currencyForTimeZone} from '../../shared/currency';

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
