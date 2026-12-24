import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemInfo, latestRelease, settingsOf } from '../src/core/system-info.js';

const GB = 1024 ** 3;
const info = {
  ServerVersion: '27.3.1', Driver: 'overlay2', CgroupVersion: '2', SecurityOptions: ['name=seccomp,profile=builtin'],
  OperatingSystem: 'Debian', KernelVersion: '6.8', Architecture: 'x86_64', NCPU: 4, MemTotal: 8 * GB,
  DockerRootDir: '/var/lib/docker', Images: 10, Containers: 5, ContainersRunning: 3,
};

test('system info: docker, disk totals and low free space', () => {
  const s = buildSystemInfo({
    info, disk: { images: 4 * GB, volumes: 2 * GB, containers: 0, buildCache: 1 * GB },
    freeBytes: 1 * GB, env: { MIN_FREE_DISK_MB: '2048' }, node: 'v22',
  });
  assert.equal(s.docker.version, '27.3.1');
  assert.equal(s.docker.seccomp, true);
  assert.equal(s.docker.os, 'Debian');
  assert.equal(s.disk.used, 7 * GB);
  assert.equal(s.disk.minFree, 2 * GB);
  assert.equal(s.disk.low, true);
  assert.equal(s.captain.node, 'v22');
  assert.equal(s.captain.version, null);
});

test('system info: unknown disk and free space', () => {
  const s = buildSystemInfo({ info, disk: null, freeBytes: Infinity, env: {} });
  assert.equal(s.disk, null);
  const t = buildSystemInfo({ info, disk: { images: 1 }, freeBytes: Infinity, env: {} });
  assert.equal(t.disk.free, null);
  assert.equal(t.disk.low, false);
});

test('settings: defaults, overrides, and secrets never by value', () => {
  const env = { READ_ONLY: 'true', NOTIFY_WEBHOOK_URL: 'https://hooks.example/secret-token', CAPTAIN_ADMIN_TOKEN: 'abc' };
  const list = settingsOf(env, { COMPOSE_ROOT: '/srv/stacks' });
  const by = Object.fromEntries(list.map((x) => [x.key, x]));
  assert.deepEqual([by.READ_ONLY.value, by.READ_ONLY.default], ['true', false]);
  assert.deepEqual([by.PATCH_MAX_AGE_DAYS.value, by.PATCH_MAX_AGE_DAYS.default], ['30', true]);
  assert.equal(by.COMPOSE_ROOT.value, '/srv/stacks');
  assert.equal(by.NOTIFY_WEBHOOK_URL.set, true);
  assert.equal(by.CAPTAIN_VIEWER_TOKEN.set, false);
  assert.ok(!JSON.stringify(list).includes('secret-token'));
  assert.ok(!JSON.stringify(list).includes('abc'));
  assert.ok(!list.some((x) => ['ADMIN_PASSWORD', 'SESSION_SECRET'].includes(x.key)));
});

test('latestRelease takes the first version heading and skips Unreleased', () => {
  assert.equal(latestRelease('# Changelog\n\n## Unreleased\n\n- x\n\n## 0.8.1\n\n- y\n\n## 0.8.0\n'), '0.8.1');
  assert.equal(latestRelease('# Changelog\n\n## Unreleased\n'), null);
  assert.equal(latestRelease(''), null);
});
