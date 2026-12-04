import { DEFAULT_DISTRIBUTION, type ResolvedDistribution } from '../../shared/distribution';

/** Set by the build when it was given a distribution (electron.vite.config.ts `define`). */
declare const __ANUBIS_DISTRIBUTION__: ResolvedDistribution | undefined;

/** The distribution this build was made with: its title, about line and help link (the app's own when none). */
export const DIST: ResolvedDistribution = typeof __ANUBIS_DISTRIBUTION__ === 'undefined' ? DEFAULT_DISTRIBUTION : __ANUBIS_DISTRIBUTION__;
