import { Dispatch, SetStateAction, useEffect } from "react";
import { ClauseRisk } from "../../../types";
import { JurisprudenceCase } from "../../../types";
import { getAutomaticDecisions } from "../../../utils/getAutomaticDecisions";
import { getKeywordSearchLinks } from "../../../utils/getKeywordSearchLinks";
import { perfMark, perfMeasure } from "./EnhancedClauseDetail";
import { jurisprudenceCacheTime } from "./enhancedClauseCaches";

const CASES_CACHE_TTL = 10 * 60 * 1000;


/**
 * Use effect qui va run les recherches necessaires liée à la jurisprudence
 * @param clause 
 * @param setKeywordSearches 
 * @param setIsLoadingDecisions 
 * @param setAutomaticDecisions 
 * @param jurisprudenceCache 
 */
export const useRun = (
    clause: ClauseRisk,
    setKeywordSearches: Dispatch<SetStateAction<{ query: string, url: string }[]>>,
    setIsLoadingDecisions: Dispatch<SetStateAction<boolean>>,
    setAutomaticDecisions: Dispatch<SetStateAction<JurisprudenceCase[]>>,
    jurisprudenceCache: Record<string, JurisprudenceCase[]>

) => {

    // L'heure de mise en mémoire vit hors du composant (enhancedClauseCaches) :
    // déclarée ici, elle était recréée vide à chaque affichage, la mémoire
    // n'était donc jamais relue et rouvrir une clause relançait la recherche
    // de jurisprudence (une dizaine de secondes) à chaque fois.
    useEffect(() => {
        const run = async () => {
            if (!clause) return;
            const key = clause.id;
            // Valid cache
            if (jurisprudenceCache[key] && jurisprudenceCacheTime[key] && Date.now() - jurisprudenceCacheTime[key] < CASES_CACHE_TTL) {
                setAutomaticDecisions(jurisprudenceCache[key]);
                setIsLoadingDecisions(false);
                setKeywordSearches(getKeywordSearchLinks(clause));
                return;
            }
            setIsLoadingDecisions(true);
            setKeywordSearches(getKeywordSearchLinks(clause));
            try {
                const dec = await getAutomaticDecisions(clause);
                // Une recherche vide (ou en échec : elle renvoie aussi []) n'est
                // pas gardée, pour être retentée à la prochaine ouverture.
                if (dec.length > 0) {
                    jurisprudenceCache[key] = dec;
                    jurisprudenceCacheTime[key] = Date.now();
                }
                setAutomaticDecisions(dec);
            } catch { setAutomaticDecisions([]); }
            setIsLoadingDecisions(false);
            perfMark(`clause:${key}:cases_ready`);
            perfMeasure(`clause:${key}:time_to_cases`, `clause:${key}:open`, `clause:${key}:cases_ready`);
        };
        run();


    }, [clause])
}