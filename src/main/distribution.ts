import { join } from 'node:path';
import { DEFAULT_DISTRIBUTION, ResolvedDistributionSchema, type ResolvedDistribution } from '../shared/distribution';

/** Set by the build (electron.vite.config.ts `define`) when it was given a distribution; absent otherwise. */
declare const __ANUBIS_DISTRIBUTION__: unknown;

function compiledIn(): ResolvedDistribution {
  const raw = typeof __ANUBIS_DISTRIBUTION__ === 'undefined' ? null : __ANUBIS_DISTRIBUTION__;
  if (raw === null) return DEFAULT_DISTRIBUTION;
  // Validated at build time already; parsing again keeps a broken build from starting half-branded.
  return ResolvedDistributionSchema.parse(raw);
}

/** The distribution this build was made with (the app's own values when none). */
export const DIST: ResolvedDistribution = compiledIn();

/**
 * Where the build put the distribution's staged files, on this machine. Packaged: `resources/distribution/` beside the
 * asar (electron-builder copies the staged folder there). Unpackaged (dev, tests): `out/distribution/`.
 */
export function stagedDir(packaged: boolean, resourcesPath: string, mainDir: string): string {
  return packaged ? join(resourcesPath, 'distribution') : join(mainDir, '..', 'distribution'); // out/main → out/distribution
}
