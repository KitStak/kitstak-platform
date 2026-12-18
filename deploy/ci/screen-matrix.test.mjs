import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { browserPlans, checkMatrix, checkSearch, lockedPath } from './screen-matrix.mjs';

const full = { crm: 'F', wms: 'F', projects: 'F', pulse: 'F', crew: 'F', ledger: 'F' };

test('each browser job covers all 19 T-19 release masks and both access overlays', () => {
  const expected = [0, 1, 2, 3, 4, 5, 8, 12, 16, 31, 32, 34, 40, 47, 55, 59, 61, 62, 63];
  for (const app of ['portal', ...Object.keys(full)]) {
    const plans = browserPlans(app);
    assert.deepEqual(
      plans
        .filter((p) => p.startsWith('C-'))
        .sort()
        .map((p) => Number(p.slice(2))),
      expected,
    );
    const product = app === 'portal' ? 'crm' : app;
    assert.ok(plans.includes('V-' + product) && plans.includes('L-' + product));
    assert.equal(plans.includes('standalone-view'), app !== 'portal');
  }
});

test('a locked route verifies the lock frame and refuses exposed app content', async () => {
  const states = { ...full, wms: 'A' };
  const page = { getByTestId: () => ({ isVisible: () => true }), locator: () => ({ count: () => 0 }) };
  await checkMatrix(page, 'wms', states, '#content');
  await assert.rejects(
    checkMatrix({ ...page, locator: () => ({ count: () => 1 }) }, 'wms', states, '#content'),
  );
  assert.equal(lockedPath('wms', 'demo', '/dashboard'), '/locked');
  assert.equal(lockedPath('crm', 'demo', '/demo'), '/demo/locked');
  assert.equal(lockedPath('crew', 'demo', '/time'), '/time');
});

test('a view-only write must return the correct reason even if the response is 402', async () => {
  const states = { ...full, projects: 'V' };
  const page = { getByTestId: () => ({ isVisible: () => false }), evaluate: () => [402, 'plan.read_only'] };
  await checkMatrix(page, 'projects', states, '#content');
  for (const response of [
    [402, 'NOT_ENTITLED'],
    [400, 'VALIDATION'],
    [200, null],
  ]) {
    await assert.rejects(checkMatrix({ ...page, evaluate: () => response }, 'projects', states, '#content'));
  }
});

test('Portal record search requires healthy sources and refuses out-of-plan records', () => {
  const answer = { ok: true, results: [{ app: 'portal' }, { app: 'crm' }] };
  checkSearch(answer, ['crm']);
  assert.throws(() => checkSearch(answer, ['ledger']));
  assert.throws(() => checkSearch({ ...answer, failed: ['crm'] }, ['crm']));
  assert.throws(() => checkSearch({ ...answer, ok: false }, ['crm']));
});
