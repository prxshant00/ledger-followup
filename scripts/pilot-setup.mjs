import { randomBytes } from 'node:crypto';
import { writeFileSync, existsSync } from 'node:fs';
const file='.env.pilot.local';
if (existsSync(file)) {
  console.log(file + ' already exists. No settings changed.');
} else {
  writeFileSync(file,[
    'LEDGER_ADMIN_PASSWORD=' + randomBytes(24).toString('base64url'),
    'LEDGER_MASTER_KEY=' + randomBytes(32).toString('base64'),
    'LEDGER_BACKUP_KEY=' + randomBytes(32).toString('base64'),
    'LEDGER_ALLOW_LIVE=0',
    'LEDGER_PUBLIC_URL=',
    'LEDGER_REPLY_DOMAIN=',
    'RESEND_API_KEY=',
    'RESEND_FROM=',
    'RESEND_WEBHOOK_SECRET=',
    'LEDGER_WEBHOOK_HOSTS=',
    'LEDGER_ALERT_EMAIL=',
    ''
  ].join('\n'),{mode:0o600,flag:'wx'});
  console.log('Created ' + file + '. Open it locally to find the administrator password. Live delivery is disabled.');
}

