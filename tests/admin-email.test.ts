import assert from 'node:assert/strict';
import test from 'node:test';
import { isAdminAccount } from '../server/admin';

const OLD = '2026-12-01T09:00:00.000Z';
const NEW = new Date(Date.now() + 60_000).toISOString();

function withEnv(vars: Record<string, string | undefined>, run: () => void) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k];
  try {
    run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('an admin email opens the console for the account that already held it', () => {
  withEnv({ ADMIN_EMAILS: 'boss@example.test', ADMIN_ACCOUNT_IDS: undefined }, () => {
    assert.equal(isAdminAccount({ id: 'USR-1', email: 'boss@example.test', createdAt: OLD }), true);
    assert.equal(isAdminAccount({ id: 'USR-1', email: ' Boss@Example.TEST ', createdAt: OLD }), true, 'case and spaces do not matter');
  });
});

test('an account registered with the admin email from now on is not an admin', () => {
  withEnv({ ADMIN_EMAILS: 'boss@example.test', ADMIN_ACCOUNT_IDS: undefined }, () => {
    assert.equal(isAdminAccount({ id: 'USR-2', email: 'boss@example.test', createdAt: NEW }), false);
    assert.equal(isAdminAccount({ id: 'USR-2', email: 'boss@example.test', createdAt: 'not a date' }), false);
  });
});

test('other accounts are not admins, and a listed account id always is', () => {
  withEnv({ ADMIN_EMAILS: undefined, ADMIN_ACCOUNT_IDS: 'usr-9' }, () => {
    assert.equal(isAdminAccount({ id: 'USR-3', email: 'someone@example.test', createdAt: OLD }), false);
    assert.equal(isAdminAccount({ id: 'USR-9', email: 'new@example.test', createdAt: NEW }), true);
  });
});
