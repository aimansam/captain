// Forgets the sign-in password set on the Settings page, so ADMIN_PASSWORD from .env works again:
//   docker exec captain node src/reset-password.js && docker restart captain
import { createSettings } from './core/settings.js';

const dataDir = process.env.DATA_DIR || '/data';
const settings = createSettings({ dataDir });
if (!settings.password.isSet()) {
  console.log('No password was set on the Settings page: Captain already uses ADMIN_PASSWORD from its .env.');
} else {
  settings.password.clear();
  console.log('Done. Restart Captain (docker restart captain), then sign in with ADMIN_PASSWORD from its .env.');
}
