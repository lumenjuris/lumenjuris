import { JurisprudenceCase, Recommendation } from '../../../types';

export const altCache: Record<string, Recommendation[]> = {};
export const altCacheTime: Record<string, number> = {};
export const jurisprudenceCache: Record<string, JurisprudenceCase[]> = {};
/** Heure de mise en mémoire de chaque recherche de jurisprudence (par clause). */
export const jurisprudenceCacheTime: Record<string, number> = {};

export function clearEnhancedClauseCaches() {
  Object.keys(jurisprudenceCacheTime).forEach((key) => delete jurisprudenceCacheTime[key]);
  Object.keys(altCache).forEach((key) => delete altCache[key]);
  Object.keys(altCacheTime).forEach((key) => delete altCacheTime[key]);
  Object.keys(jurisprudenceCache).forEach((key) => delete jurisprudenceCache[key]);
}
