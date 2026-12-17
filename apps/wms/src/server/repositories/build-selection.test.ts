import { expect, it } from 'vitest';
import { checkBuildSelection } from './build-selection';
const build = { coreItemId: 'core', kitProductId: 'kit', remainingUnits: 3 };
const kit = { id: 'kit', coreItemId: 'core' };
it('checks both recorded kit identities and permits selection for unmapped builds', () => {
  expect(() => checkBuildSelection(build, kit, 3)).not.toThrow();
  expect(() => checkBuildSelection({ ...build, coreItemId: null, kitProductId: null }, kit, 1)).not.toThrow();
  expect(() => checkBuildSelection(build, { ...kit, id: 'other' }, 1)).toThrow('linked');
  expect(() => checkBuildSelection(build, { ...kit, coreItemId: null }, 1)).toThrow('linked');
});
it.each([0, 1.5, 4, Number.NaN])('rejects quantity %s outside the whole remaining plan', (n) => {
  expect(() => checkBuildSelection(build, kit, n)).toThrow('remaining');
});
