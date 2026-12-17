// Only demo identities reach stdout. Connection failures may include credentials.
import { prepare } from '../src/dev-plan';
prepare(process.argv.slice(2)).then(
  (accounts) => console.log(JSON.stringify(accounts)),
  () => {
    console.error(
      'Plan refused. Check local seed, identities, roles and plan arguments in scripts/dev-plan.md.',
    );
    process.exitCode = 1;
  },
);
