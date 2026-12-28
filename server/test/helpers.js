import { createApp } from '../src/app.js';
import * as demo from '../src/demo.js';
import { createUsers } from '../src/core/users.js';

/** Captain with one admin, `admin` / correct-horse, unless `users` says otherwise. */
export async function start(opts = {}) {
  const users = createUsers({ seed: [{ name: 'admin', role: 'admin', password: 'correct-horse' }] });
  const app = createApp({ secret: 's3cret', backend: demo, demo: true, users, ...opts });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';

  const call = async (path, { method = 'GET', body, auth = true } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth && cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { status: res.status, json, text, headers: res.headers };
  };

  const login = async (password = 'correct-horse', name = 'admin') => {
    const r = await call('/api/login', { method: 'POST', body: { name, password }, auth: false });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return r;
  };

  return { base, call, login, close: () => new Promise((r) => server.close(r)) };
}
