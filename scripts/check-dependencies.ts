import { assertCleanDependencies } from '@mnaoumov/typescript-dev-toolkit/check-dependencies';
import { exitIfScriptDisabled } from '@mnaoumov/typescript-dev-toolkit/env-toggle';

exitIfScriptDisabled();

await assertCleanDependencies();
