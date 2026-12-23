/**
 * The role dimension of the configuration matrix (CONFIGURATION_MATRIX.md section 4, CFG-10): the
 * contract of what each role may and may not do, and the runner every app's `role-contract.test.ts`
 * puts its own central check through. Pure: unlike the package root, nothing here opens a database,
 * so an app's unit tests can import it.
 */
export * from './types';
export * from './contract';
export * from './runner';
