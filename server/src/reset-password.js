// Forgets the sign-in password set in Captain:
//   docker exec captain node src/reset-password.js && docker restart captain
// Afterwards ADMIN_PASSWORD from .env works again or, without one, Captain prints a new setup code
// in its log (docker logs captain) to pick a new password with.
import { createSettings } from './core/settings.js';

const dataDir = process.env.DATA_DIR || '/data';
const settings = createSettings({ dataDir });
const after = process.env.ADMIN_PASSWORD
  ? 'sign in with ADMIN_PASSWORD from its .env'
  : 'open it and enter the setup code from its log (docker logs captain) to pick a new password';
if (!settings.password.isSet()) {
  console.log(`No password was set in Captain. ${process.env.ADMIN_PASSWORD ? 'It uses ADMIN_PASSWORD from its .env.' : 'Restart it, then open it and enter the setup code from its log.'}`);
} else {
  settings.password.clear();
  console.log(`Done. Restart Captain (docker restart captain), then ${after}.`);
}
