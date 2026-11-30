/**
 * Mémoire des réponses déjà obtenues pour une clause (détail, recommandations,
 * jurisprudence), le temps d'une analyse.
 *
 * Rouvrir une clause relançait ses trois demandes (environ 5 s, 2 s et 11 s)
 * pour obtenir la même chose. On garde donc la promesse de chaque réponse :
 * la fiche rouverte s'affiche aussitôt, et une réponse encore en route n'est
 * pas redemandée. Les réponses de l'IA sont celles du premier appel, à
 * l'identique ; rien n'est changé à ce qui lui est demandé.
 */
export type ClauseCacheEntry = Record<string, Promise<unknown> | undefined>;

/** Mémoire d'une analyse : une entrée par clause. Remplacée à chaque nouvelle analyse. */
export type ClauseCache = Map<string, ClauseCacheEntry>;

export function entryFor(cache: ClauseCache, clauseId: string): ClauseCacheEntry {
  let entry = cache.get(clauseId);
  if (!entry) {
    entry = {};
    cache.set(clauseId, entry);
  }
  return entry;
}

/**
 * Réponse en mémoire, sinon `load()`.
 * - `keep` : dit si le résultat vaut d'être gardé (un résultat vide ne l'est
 *   pas : il sera redemandé à la prochaine ouverture, comme avant) ;
 * - `force` : ignore la mémoire (boutons « Réessayer »).
 * Un échec n'est jamais gardé.
 */
export function cached<T>(
  entry: ClauseCacheEntry,
  slot: string,
  load: () => Promise<T>,
  keep: (value: T) => boolean = () => true,
  force = false
): Promise<T> {
  const existing = entry[slot];
  if (!force && existing) return existing as Promise<T>;
  const promise = load();
  entry[slot] = promise;
  const forget = () => {
    if (entry[slot] === promise) delete entry[slot];
  };
  promise.then((value) => {
    if (!keep(value)) forget();
  }, forget);
  return promise;
}
