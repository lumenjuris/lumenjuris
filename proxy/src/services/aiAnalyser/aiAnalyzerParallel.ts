import type { ClauseRisk, AnalysisContext } from "./types.js";
import { buildClauseExtractionPromptForAI } from "./buildingPrompt.js";
import { parseAIResponse } from "./parsingData.js";
import { callPythonOpenAi } from "./aiAnalyzer.js";

/**
 * Analyse « rapide » d'un contrat, demandée par le complément Word (`fast: true`).
 *
 * L'analyse classique envoie le contrat entier en un seul appel : l'IA recopie
 * alors toutes les clauses à risque l'une après l'autre, et la durée grandit
 * avec la longueur du contrat. Ici le contrat est découpé en parties, analysées
 * EN MÊME TEMPS avec les mêmes consignes ; l'attente devient celle de la partie
 * la plus longue.
 *
 * Les positions (startIndex / endIndex) ne sont pas renvoyées : elles seraient
 * relatives à une partie, pas au contrat. Le complément Word retrouve les
 * clauses par recherche de texte et ne s'en sert pas.
 */

/**
 * Taille visée d'une partie, en caractères (un peu moins d'une page). Petite
 * exprès : c'est le nombre de clauses à rédiger par partie qui fait la durée,
 * et une page dense en contient déjà plusieurs.
 */
const PART_TARGET_CHARS = 2500;
/** En dessous, un seul appel suffit : découper n'apporterait rien. */
const SINGLE_CALL_MAX_CHARS = 2000;
/** Le moteur Python traite au plus 5 appels IA à la fois : au-delà, les parties attendraient leur tour. */
const MAX_PARTS = 5;

/** Découpe le contrat en parties de taille voisine, sans jamais couper un paragraphe. */
export function splitContractIntoParts(content: string): string[] {
  if (content.length <= SINGLE_CALL_MAX_CHARS) return [content];

  const partCount = Math.min(MAX_PARTS, Math.ceil(content.length / PART_TARGET_CHARS));
  const targetSize = Math.ceil(content.length / partCount);
  const paragraphs = content.split(/(?<=\n)/); // le saut de ligne reste attaché à son paragraphe

  const parts: string[] = [];
  let current = "";
  for (const paragraph of paragraphs) {
    const isLastPart = parts.length === partCount - 1;
    if (!isLastPart && current.length > 0 && current.length + paragraph.length > targetSize) {
      parts.push(current);
      current = "";
    }
    current += paragraph;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/**
 * Consignes ajoutées à la fin des consignes d'analyse. La durée d'un appel
 * dépend surtout de la longueur de la réponse (mesuré : ~1 300 caractères et
 * ~3,5 s par clause avec les consignes d'origine). Le complément Word n'affiche
 * ni la suggestion ni les positions : il demande son propre détail, ses
 * recommandations et sa jurisprudence à l'ouverture d'une clause.
 */
const CONCISE_OUTPUT_RULES = `

CONSIGNES DE CONCISION (elles priment sur les consignes de format ci-dessus) :
- "text" : uniquement le passage qui pose problème, copié mot pour mot (une à trois phrases), jamais l'article entier.
- "justification" : deux phrases au maximum.
- "suggestion" : chaîne vide "" (elle est demandée à part, plus tard).
- "startIndex" et "endIndex" : mets 0, ils ne sont pas utilisés.
- "keywords" : trois au maximum.
- Ne signale pas deux fois le même passage.`;

/** Analyse une partie ; un second essai si l'appel échoue ou si la réponse est illisible. */
async function analysePart(
  label: string,
  text: string,
  context: AnalysisContext | undefined,
  userId: number | undefined,
): Promise<ClauseRisk[]> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const startedAt = Date.now();
      const response = await callPythonOpenAi(
        buildClauseExtractionPromptForAI(`${CONCISE_OUTPUT_RULES}\n\n${label}`, text, context),
        userId,
      );
      const clauses = parseAIResponse(response);
      console.log(
        `[analyze-contract/fast] ${text.length} caractères analysés en ${Date.now() - startedAt} ms : ${clauses.length} clause(s), réponse de ${response.length} caractères (essai ${attempt + 1})`,
      );
      // « { "clauses": [] } » est une réponse valide : cette partie n'a rien de risqué.
      if (clauses.length > 0 || /"clauses"\s*:\s*\[\s*\]/.test(response)) return clauses;
      lastError = new Error("Réponse de l'IA illisible");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

const normalise = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

export async function analyzeContractInParallel(
  content: string,
  context?: AnalysisContext,
  userId?: number,
): Promise<ClauseRisk[]> {
  const parts = splitContractIntoParts(content);
  const results = await Promise.allSettled(
    parts.map((part, index) =>
      analysePart(
        parts.length === 1
          ? "CONTRAT À ANALYSER:"
          : `CONTRAT À ANALYSER (partie ${index + 1} sur ${parts.length} du contrat — n'analyse que ce passage) :`,
        part,
        context,
        userId,
      ),
    ),
  );

  // Aucune partie n'a abouti : on le dit, plutôt que d'annoncer « aucun risque ».
  if (results.every((result) => result.status === "rejected")) {
    console.error("[analyze-contract/fast]", (results[0] as PromiseRejectedResult).reason);
    throw new Error("Le service d'analyse IA est momentanément indisponible. Réessayez dans un instant.");
  }

  const seen = new Set<string>();
  const clauses: ClauseRisk[] = [];
  results.forEach((result, partIndex) => {
    if (result.status !== "fulfilled") return;
    result.value.forEach((clause, clauseIndex) => {
      const key = normalise(clause.content);
      if (!key || seen.has(key)) return;
      seen.add(key);
      clauses.push({
        ...clause,
        id: `ai-clause-${Date.now()}-${partIndex}-${clauseIndex}`,
        startIndex: undefined,
        endIndex: undefined,
      });
    });
  });
  return clauses;
}
