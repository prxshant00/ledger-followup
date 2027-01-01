/** Existing workspace currency convention; no currency conversion or recipient inference. */
export function currencyForTimeZone(timeZone:string):string{
  if(timeZone.startsWith('Asia/Kolkata')||timeZone.startsWith('Asia/Calcutta'))return 'INR';
  if(timeZone.startsWith('Europe/London'))return 'GBP';
  if(timeZone.startsWith('Europe/'))return 'EUR';
  if(timeZone.startsWith('Australia/'))return 'AUD';
  return 'USD';
}
