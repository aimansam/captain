// Gives someone who can't sign in a new password, from the host:
//   docker exec captain node src/reset-password.js [username] && docker restart captain
// Without a username it takes the only admin. The account is turned on again if it was off. With no
// admin yet, it makes the first one: for someone who no longer knows the password from before accounts.
import { createUsers, normalName } from './core/users.js';
import { newToken } from './core/settings.js';

const users = createUsers({ dataDir: process.env.DATA_DIR || '/data' });
const list = users.list();
const wanted = normalName(process.argv[2]);
const admins = list.filter((u) => u.role === 'admin');
const user = wanted ? list.find((u) => u.name === wanted) : admins.length === 1 ? admins[0] : null;

if (!admins.length && !user) {
  if (wanted) {
    const password = newToken().slice(0, 16);
    try {
      users.add({ name: wanted, role: 'admin', password });
      console.log(`Made the first admin.\nUsername: ${wanted}\nPassword: ${password}`);
      console.log('Restart Captain to use it (docker restart captain), then change it after signing in.');
    } catch (e) {
      console.error(e.message);
      process.exitCode = 1;
    }
  } else {
    console.log('Captain has no admin yet. Open it to make your account, or make it here:');
    console.log('docker exec captain node src/reset-password.js <username>');
  }
} else if (!user) {
  console.error(`${wanted ? `There is no user named ${wanted}.` : 'There are several admins: say which one.'} Users: ${list.map((u) => `${u.name} (${u.role})`).join(', ')}`);
  console.error('Usage: docker exec captain node src/reset-password.js <username>');
  process.exitCode = 1;
} else {
  const password = newToken().slice(0, 16);
  users.update(user.id, { password, off: false });
  console.log(`Username: ${user.name}\nNew password: ${password}`);
  console.log('Restart Captain to use it (docker restart captain), then change it after signing in.');
}
