/** Only the per-service login needs a separate handle for the original warehouse. */
export function restrictedWarehouse(env: NodeJS.ProcessEnv = process.env) {
  const url = env.DATABASE_URL?.trim() || env.POSTGRES_URL?.trim();
  return Boolean(url && URL.canParse(url) && new URL(url).username.split('.')[0] === 'kitstak_wms');
}
