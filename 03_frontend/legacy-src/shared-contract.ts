// Type check only. The build puts the web versions where the shared chart expects its own,
// so every export the shared code calls must keep a compatible signature.
import type * as SharedLoader from '../../01_pairUSDT/templates/chart-lazy-load.js';
import type * as SharedUi from '../../01_pairUSDT/templates/chart-ui.js';
import type * as WebLoader from './chart/chart-lazy-load.js';
import type * as WebUi from './chart/chart-ui.js';

type Replaces<Shared, Web extends Shared> = [Shared, Web];
export type Contract = [
  Replaces<typeof SharedLoader, typeof WebLoader>,
  Replaces<typeof SharedUi, typeof WebUi>,
];
