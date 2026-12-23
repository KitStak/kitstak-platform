/**
 * @kitstak/config-matrix: the 64-configuration harness of docs/architecture/CONFIGURATION_MATRIX.md
 * (T-07). The generator (`configurations`), the oracle (`oracle`, `capabilities`), the known
 * failures, the data setup (`fixtures`) and the Vitest runner (`runner`). Test code only: no app
 * imports it outside its `*.matrix.test.ts` files.
 */
export * from './configurations';
export * from './cut';
export * from './capabilities';
export * from './oracle';
export * from './known-failures';
export * from './fixtures';
export * from './runner';
export * from './results';
export * from './probes';
