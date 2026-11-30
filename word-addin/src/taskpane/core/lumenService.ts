import {
  AnalysisContext,
  ClauseAI,
  ClauseRisk,
  ContractDraft,
  DraftVariable,
  ImportanceChamp,
  JurisprudenceCase,
  Recommendation,
  WizardQuestion,
} from "./types";

/* global localStorage, fetch, window, Response, setTimeout, clearTimeout, Office, TextDecoder */

/**
 * Client des endpoints LumenJuris — les MÊMES routes que la page « Analyse
 * des risques » de la plateforme :
 *  - POST /api/addin/login       → JWT (Bearer) pour le complément
 *  - POST /api/analyzer/analyze-contract  → ClauseRisk[] (analyse IA du proxy)
 *  - POST /api/analyzer/recommend-clause  → recommandations alternatives
 *  - POST /api/legal-text/jurisprudence   → recherche hybride (backend Python)
 *  - POST /api/assistant/addin-clause-detail → détail clause (issues/advice)
 *  - POST /api/assistant/addin-question      → question libre sur une clause
 *    (les prompts sont construits par le proxy, jamais ici)
 *
 * Auth : l'iframe Word ne reçoit pas le cookie httpOnly `authLumenJuris`,
 * le proxy accepte donc aussi `Authorization: Bearer <jwt>` (voir
 * proxy/src/middleware/authMiddleware.ts).
 */

// En local (développement), on parle au proxy lancé sur la machine (port 3000).
// En ligne, on parle au proxy du site actuel app.lumenjuris.com : les comptes
// des utilisateurs (et le compte de test fourni à Microsoft) sont dans sa base.
export const PROXY_BASE =
  typeof window !== "undefined" &&
  (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? "http://localhost:3000"
    : "https://app.proxy.lumenjuris.com";

/**
 * Réveille le serveur dès l'ouverture du volet : l'hébergeur l'endort après
 * quelques minutes sans visite et le réveil prend jusqu'à 15 secondes. Ainsi,
 * la connexion qui suit ne paie pas cette attente.
 */
export function wakeServer(): void {
  fetch(`${PROXY_BASE}/health`).catch(() => {
    /* best-effort */
  });
}

let lastEngineWake = 0;

/**
 * Réveille le moteur Python (une quinzaine de secondes de démarrage quand
 * l'hébergeur l'a endormi) avant que l'utilisateur ne lance une action : la
 * détection du contrat, l'analyse et la jurisprudence passent toutes par lui.
 * Au plus une fois par minute. Appel direct et sans suite : un refus ici ne
 * doit ni déconnecter l'utilisateur ni afficher d'erreur.
 */
export function wakeEngines(): void {
  const token = getToken();
  const now = Date.now();
  if (!token || now - lastEngineWake < 60000) return;
  lastEngineWake = now;
  fetch(`${PROXY_BASE}/api/template/import/warmup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...CLIENT_SOURCE_HEADER, Authorization: `Bearer ${token}` },
    body: "{}",
  }).catch(() => {
    /* best-effort */
  });
}

const TOKEN_KEY = "lumen-addin-token";

export class AuthError extends Error {
  constructor(message?: string) {
    super(message);
    // Compilation ES5 : sans cette ligne, `instanceof AuthError` est toujours faux.
    Object.setPrototypeOf(this, AuthError.prototype);
  }
}

/** Quota de l'offre épuisé (HTTP 402) — ex. contrats générés. */
export class QuotaExceededError extends Error {
  constructor(message?: string) {
    super(message);
    // Compilation ES5 : sans cette ligne, `instanceof QuotaExceededError` est toujours faux.
    Object.setPrototypeOf(this, QuotaExceededError.prototype);
  }
}

/**
 * Origine des appels : lue par le proxy (middleware clientSource) pour
 * distinguer dans le suivi d'usage ce qui vient du complément Word.
 */
const CLIENT_SOURCE_HEADER = { "x-lumen-client": "word-addin" };

export const getToken = (): string | null => localStorage.getItem(TOKEN_KEY);
export const clearToken = (): void => localStorage.removeItem(TOKEN_KEY);



type Method = "GET" | "POST" | "PUT" | "DELETE";

export async function request<T>(method: Method, endpoint: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...CLIENT_SOURCE_HEADER };
  // Toutes les routes métier exigent l'authentification en production :
  // le Bearer est envoyé dès qu'une session existe (login obligatoire côté UI).
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const send = () =>
    fetch(`${PROXY_BASE}${endpoint}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  let response: Response;
  try {
    response = await send();
  } catch {
    // Échec réseau (serveur en train de se réveiller, coupure brève) : un
    // second essai après une courte pause avant d'afficher l'erreur.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    try {
      response = await send();
    } catch {
      throw new Error(
        "Serveur Lumen Juris injoignable. Vérifiez votre connexion internet puis réessayez."
      );
    }
  }
  if (response.status === 401) {
    clearToken();
    const data = (await response.json().catch(() => ({}))) as { message?: string };
    throw new AuthError(data.message || "Session expirée — reconnectez-vous.");
  }
  if (response.status === 402) {
    const data = (await response.json().catch(() => ({}))) as { message?: string };
    throw new QuotaExceededError(
      data.message || "Quota de votre offre épuisé. Passez à un plan supérieur sur app.lumenjuris.com."
    );
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let message = "";
    try {
      // Le relais répond { message }, le moteur Python { detail }.
      const data = JSON.parse(text) as { message?: unknown; detail?: unknown };
      if (typeof data.message === "string") message = data.message;
      else if (typeof data.detail === "string") message = data.detail;
    } catch {
      /* réponse non JSON */
    }
    throw new Error(message || `Le service a répondu par une erreur (${response.status}). Réessayez dans un instant.`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const post = <T,>(endpoint: string, body: unknown): Promise<T> => request<T>("POST", endpoint, body);
const get = <T,>(endpoint: string): Promise<T> => request<T>("GET", endpoint);



/** Connexion avec les identifiants de la plateforme LumenJuris. */
export async function login(email: string, password: string): Promise<void> {
  const data = await post<{ success: boolean; token?: string; message?: string }>("/api/addin/session", {
    email,
    password,
  });
  if (!data.success || !data.token) throw new Error(data.message || "Connexion refusée");
  localStorage.setItem(TOKEN_KEY, data.token);
}

/**
 * Messages affichés pour les codes d'erreur que le serveur renvoie à la fenêtre
 * de connexion (auth-dialog.html#error=…), voir backNode authGoogle / authMicrosoft.
 */
const ERREURS_CONNEXION: Record<string, string> = {
  banned: "Ce compte est suspendu. Contactez le support Lumen Juris.",
  annule: "Connexion annulée.",
  "state-expire": "La connexion a pris trop de temps. Recommencez.",
  "google-email-non-verifie":
    "Votre adresse Google n'est pas vérifiée. Vérifiez-la chez Google, ou connectez-vous par e-mail et mot de passe.",
  userNotCreated: "Votre compte Lumen Juris n'a pas pu être créé. Réessayez ou contactez le support.",
  "google-erreur": "Google a renvoyé une erreur. Réessayez dans un instant.",
  microsoft_error: "Microsoft a renvoyé une erreur. Réessayez dans un instant.",
};

/** Message quand la fenêtre de connexion ne s'ouvre pas (codes de l'API Office). */
function messageOuvertureImpossible(code: number, detail: string): string {
  if (code === 12007) return "Une fenêtre de connexion est déjà ouverte. Fermez-la puis réessayez.";
  if (code === 12011)
    return "Votre navigateur bloque les fenêtres pop-up. Autorisez-les pour cette page, ou connectez-vous par e-mail et mot de passe.";
  return `Impossible d'ouvrir la fenêtre de connexion (${detail || `code ${code}`}).`;
}

/** Message quand la fenêtre de connexion signale un incident (codes de l'API Office). */
function messageIncidentFenetre(code: number | undefined): string {
  // 12006 = fenêtre fermée par l'utilisateur ; 12002 = page introuvable ;
  // 12003 = redirection vers une page HTTP (HTTPS obligatoire).
  if (code === 12006) return "Connexion annulée.";
  if (code === 12002) return "La page de connexion est momentanément indisponible. Réessayez dans un instant.";
  if (code === 12003) return "Word a refusé une redirection non sécurisée pendant la connexion (code 12003).";
  return `La fenêtre de connexion a rencontré une erreur (code ${code}).`;
}

/** Délai maximal d'une connexion Google / Microsoft (durée de validité du `state` côté serveur). */
const DELAI_CONNEXION_MS = 15 * 60 * 1000;

/** Fenêtre de connexion ouverte : Office n'en accepte qu'une à la fois (erreur 12007). */
let fenetreDeConnexion: Office.Dialog | null = null;

/**
 * Connexion via Google ou Microsoft. Les pages de connexion de ces fournisseurs
 * refusent l'iframe du volet : on les ouvre dans une fenêtre de dialogue Office
 * (auth-dialog.html), qui renvoie le JWT par messageParent une fois connecté.
 *
 * La promesse se termine toujours, une seule fois : jeton reçu, erreur
 * renvoyée par le serveur, fenêtre fermée, annulation depuis le volet
 * (`onCancelReady`) ou délai dépassé. Sans cela, l'écran de connexion restait
 * grisé dès que la fenêtre finissait sur une page qui ne prévient pas le volet.
 */
export function loginWithProvider(
  provider: "google" | "microsoft",
  onCancelReady?: (cancel: () => void) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    // Hors de Word (taskpane.html ouvert directement dans un navigateur),
    // Office.context.ui n'existe pas : la fenêtre de dialogue est impossible.
    if (typeof Office === "undefined" || !Office.context || !Office.context.ui) {
      reject(new Error("La connexion Google / Microsoft ne fonctionne que dans Word (pas dans un navigateur seul)."));
      return;
    }

    let termine = false;
    let dialog: Office.Dialog | null = null;
    let minuterie: ReturnType<typeof setTimeout> | undefined;

    const fermer = (fenetre: Office.Dialog | null) => {
      try {
        if (fenetre) fenetre.close();
      } catch {
        /* déjà fermée */
      }
    };
    const terminer = (erreur?: Error) => {
      if (termine) return;
      termine = true;
      if (minuterie) clearTimeout(minuterie);
      if (fenetreDeConnexion === dialog) fenetreDeConnexion = null;
      if (erreur) reject(erreur);
      else resolve();
    };

    // Annulation depuis le volet. Fermer la fenêtre par le code ne déclenche
    // pas l'événement 12006 : on termine donc explicitement.
    if (onCancelReady) {
      onCancelReady(() => {
        fermer(dialog);
        terminer(new Error("Connexion annulée."));
      });
    }

    // Une fenêtre restée ouverte d'une tentative précédente bloquerait celle-ci.
    fermer(fenetreDeConnexion);
    fenetreDeConnexion = null;

    // Relatif à taskpane.html : fonctionne en local (racine) et en prod (/word-addin/).
    const url = new URL(`auth-dialog.html?provider=${provider}`, window.location.href).toString();

    // promptBeforeOpen: false = ouverture directe, sans la demande d'autorisation
    // d'Office sur le web. Possible parce que l'appel part du clic lui-même.
    const ouvrir = (essai: number) => {
      Office.context.ui.displayDialogAsync(url, { height: 70, width: 40, promptBeforeOpen: false }, (result) => {
        if (result.status === Office.AsyncResultStatus.Failed) {
          if (termine) return;
          const code = result.error.code;
          // La fermeture d'une fenêtre est asynchrone : la précédente peut encore exister un instant.
          if (code === 12007 && essai < 2) {
            setTimeout(() => {
              if (!termine) ouvrir(essai + 1);
            }, 1000);
            return;
          }
          // 12011 (navigateur qui bloque les pop-up, Word sur le web) : on ne
          // rappelle surtout PAS displayDialogAsync d'ici. Office vient
          // d'afficher son propre avertissement ; un second appel en poserait
          // un autre par-dessus, impossible à fermer, et le volet resterait bloqué.
          terminer(new Error(messageOuvertureImpossible(code, result.error.message)));
          return;
        }

        // Annulé depuis le volet pendant l'ouverture : on referme aussitôt.
        if (termine) {
          fermer(result.value);
          return;
        }

        dialog = result.value;
        fenetreDeConnexion = dialog;
        minuterie = setTimeout(() => {
          fermer(dialog);
          terminer(new Error("La connexion n'a pas abouti. Réessayez, ou connectez-vous par e-mail et mot de passe."));
        }, DELAI_CONNEXION_MS);

        dialog.addEventHandler(Office.EventType.DialogMessageReceived, (arg) => {
          fermer(dialog);
          let data: { token?: string | null; error?: string | null } = {};
          try {
            data = JSON.parse((arg as { message: string }).message);
          } catch {
            /* message illisible */
          }
          if (data.token) {
            localStorage.setItem(TOKEN_KEY, data.token);
            terminer();
            return;
          }
          const code = String(data.error || "inconnue").replace(/[^\w-]/g, "").slice(0, 40);
          terminer(
            new Error(
              Object.prototype.hasOwnProperty.call(ERREURS_CONNEXION, code)
                ? ERREURS_CONNEXION[code]
                : `La connexion a échoué (${code}). Réessayez ou utilisez votre e-mail et mot de passe.`
            )
          );
        });

        dialog.addEventHandler(Office.EventType.DialogEventReceived, (arg) => {
          const code = (arg as { error?: number }).error;
          // Sur une erreur de page, la fenêtre reste ouverte : on la ferme,
          // sinon le prochain clic échoue (une seule fenêtre à la fois).
          if (code !== 12006) fermer(dialog);
          terminer(new Error(messageIncidentFenetre(code)));
        });
      });
    };

    ouvrir(0);
  });
}



/** Contexte par défaut (mêmes valeurs que le formulaire plateforme). */
export const DEFAULT_CONTEXT: AnalysisContext = {
  contractType: "",
  userRole: "",
  specificQuestions: "",
  analysisDepth: "detailed",
  interestOrientation: "balanced",
  mission: "",
  legalRegime: "",
  contractObjective: "",
};

/**
 * Détection IA du contrat pour pré-remplir le formulaire d'analyse —
 * même route que la plateforme (`detectContractWithAI`).
 */
export async function detectContract(text: string): Promise<Partial<AnalysisContext>> {
  return post<Partial<AnalysisContext>>("/api/analyzer/detect-contract", { text });
}

/** Analyse du document — même payload que ContractAnalysis.tsx. */
export async function analyzeContract(content: string, context: AnalysisContext): Promise<ClauseRisk[]> {
  const data = await post<{ success: boolean; clauses: ClauseRisk[] }>("/api/analyzer/analyze-contract", {
    content,
    context,
  });
  return (data.clauses ?? []).map((clause, i) => ({
    ...clause,
    id: clause.id || `clause-${i}`,
  }));
}

/** Recommandations alternatives — même route que la modale plateforme. */
export async function fetchRecommendations(
  clause: ClauseRisk,
  context?: AnalysisContext
): Promise<Recommendation[]> {
  const data = await post<
    | { title?: string; clauseText: string; benefits?: string; riskReduction?: string }[]
    | { recommendations?: { title?: string; clauseText: string; benefits?: string; riskReduction?: string }[] }
  >("/api/analyzer/recommend-clause", { clause, context });
  const items = Array.isArray(data) ? data : (data.recommendations ?? []);
  return items
    .filter((r) => r && r.clauseText)
    .map((r) => ({
      title: r.title ?? "",
      clauseText: r.clauseText,
      benefits: r.benefits ?? "",
      riskReduction: r.riskReduction ?? "",
    }));
}

/* ------------------- Jurisprudence (repris de getAutomaticDecisions.ts) ------------------- */

const STOPWORDS = new Set([
  "le", "la", "les", "un", "une", "des", "de", "du", "d'un", "d'une", "et", "ou",
  "en", "au", "aux", "ce", "cette", "ces", "qui", "que", "dont", "pour", "par",
  "sur", "dans", "avec", "sans", "est", "sont", "être", "peut", "il", "elle",
  "ne", "pas", "plus", "très", "son", "sa", "ses", "leur", "leurs", "cela",
  "clause", "contrat", "risque", "juridique",
]);

function significantTerms(text: string, max: number): string[] {
  return (text || "")
    .toLowerCase()
    .replace(/[^a-zà-öø-ÿ0-9\s-]/gi, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && !STOPWORDS.has(w))
    .slice(0, max);
}

function buildJurisprudenceQueries(clause: ClauseRisk): string[] {
  const kw = (clause.keywords ?? []).filter(Boolean);
  const queries: string[] = [];
  const q1 = [clause.type, ...kw.slice(0, 2)].filter(Boolean).join(" ").trim();
  if (q1) queries.push(q1);
  const q2 = kw.slice(1, 5).join(" ").trim();
  if (q2 && q2 !== q1) queries.push(q2);
  const q3 = [clause.type, ...significantTerms(clause.justification, 4)].join(" ").trim();
  if (q3 && !queries.includes(q3)) queries.push(q3);
  return queries.slice(0, 3);
}

function buildJurisprudenceContext(clause: ClauseRisk): string {
  const ref = Array.isArray(clause.legalReference) ? clause.legalReference.join(", ") : clause.legalReference;
  return [
    `Type de clause : ${clause.type}.`,
    `Problème juridique identifié : ${clause.justification}`,
    ref ? `Références légales : ${ref}.` : "",
    `Clause : ${clause.content.slice(0, 800)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Recherche hybride de jurisprudence — même flux que la plateforme. */
export async function fetchJurisprudence(clause: ClauseRisk): Promise<JurisprudenceCase[]> {
  const queries = buildJurisprudenceQueries(clause);
  if (queries.length === 0) return [];
  const data = await post<Record<string, unknown>[]>("/api/legal-text/jurisprudence", {
    queries,
    context: buildJurisprudenceContext(clause),
  });
  if (!Array.isArray(data)) return [];
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  return data
    .map((item: Record<string, unknown>, i) => ({
      id: text(item.url) || `case-${i}`,
      title: text(item.title),
      url: text(item.url),
      summary: text(item.summary),
      court: text(item.court),
      year: Number(item.year) || undefined,
      relevanceScore: (item.relevanceScore as number) || 0.8,
      citation: text(item.citation) || undefined,
      date: text(item.date) || undefined,
      keyPrinciples: item.keyPrinciples as string[] | undefined,
      litige: text(item.litige) || undefined,
      resultat: text(item.resultat) || undefined,
      solution: text(item.solution) || undefined,
    }))
    .filter((c) => c.title || c.url);
}

/* ------------------- Détail clause & question (proxy /api/assistant) ------------------- */

/** Appelle une aide IA du proxy : le proxy construit le prompt à partir des données. */
async function callAssistant(route: string, data: unknown): Promise<string> {
  const response = await post<{ content?: string }>(`/api/assistant/${route}`, data);
  return response.content ?? "";
}

const parseClauseAI = (txt: string): ClauseAI =>
  JSON.parse(
    (txt || "{}")
      .trim()
      .replace(/^[\s\S]*?({)/, "$1")
      .replace(/```(?:json)?|```/gi, "")
  );

/** Détail IA d'une clause (prompt construit par le proxy). */
export async function fetchClauseDetail(clause: ClauseRisk): Promise<ClauseAI> {
  return parseClauseAI(await callAssistant("addin-clause-detail", { clauseText: clause.content }));
}

/** Question libre sur une clause (équivalent ChatUI de la modale). */
export async function askQuestion(clause: ClauseRisk, question: string): Promise<string> {
  return callAssistant("addin-question", {
    clauseText: clause.content,
    clauseType: clause.type,
    justification: clause.justification,
    question,
  });
}


/* ================================================================
 * Génération de contrat « de zéro » — mêmes routes et même lecture
 * des réponses que la plateforme (front/generateur/contractAi.ts).
 * Les prompts sont construits par le proxy, jamais ici.
 * ================================================================ */

async function callGenerator(route: "generate-questions" | "generate-draft", body: object): Promise<string> {
  const data = await post<{ content?: string }>(`/api/template/${route}`, body);
  return data.content ?? "";
}

/** Isole le premier bloc JSON ([...] ou {...}) d'une réponse potentiellement bavarde. */
function extractJson(s: string): string {
  const openArr = s.indexOf("[");
  const closeArr = s.lastIndexOf("]");
  const openObj = s.indexOf("{");
  const closeObj = s.lastIndexOf("}");
  if (openArr !== -1 && (openObj === -1 || openArr < openObj) && closeArr > openArr) {
    return s.slice(openArr, closeArr + 1);
  }
  if (openObj !== -1 && closeObj > openObj) return s.slice(openObj, closeObj + 1);
  return s;
}

function lireImportance(v: unknown): ImportanceChamp | undefined {
  const s =
    typeof v === "string"
      ? v.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      : "";
  return s === "obligatoire" || s === "recommande" || s === "optionnel" ? s : undefined;
}

let qCounter = 0;

/** Étape 1 : questions de cadrage (gratuit, sans quota). */
export async function generateContractQuestions(title: string): Promise<WizardQuestion[]> {
  const out = await callGenerator("generate-questions", { title });
  let arr: unknown;
  try {
    arr = JSON.parse(extractJson(out));
  } catch {
    arr = null;
  }
  if (!Array.isArray(arr)) throw new Error("Questions illisibles");
  const questions = (arr as unknown[])
    .map((raw): WizardQuestion | null => {
      const o = raw as { question?: unknown; type?: unknown; options?: unknown; hint?: unknown };
      const question = typeof o.question === "string" ? o.question.trim() : "";
      if (!question) return null;
      const options = Array.isArray(o.options) ? o.options.map((x) => String(x).trim()).filter(Boolean) : [];
      const type: "choice" | "text" = o.type === "text" || options.length === 0 ? "text" : "choice";
      const hint = typeof o.hint === "string" && o.hint.trim() ? o.hint.trim() : undefined;
      qCounter += 1;
      return { id: `q${qCounter}`, question, type, hint, options: type === "choice" ? options.slice(0, 4) : undefined };
    })
    .filter((q): q is WizardQuestion => q !== null)
    .slice(0, 8);
  if (questions.length === 0) throw new Error("Aucune question générée");
  return questions;
}

function parseDraft(out: string, title: string): ContractDraft {
  try {
    const j = JSON.parse(extractJson(out)) as { title?: unknown; variables?: unknown; sections?: unknown };
    if (j && Array.isArray(j.sections)) {
      const variables = Array.isArray(j.variables)
        ? (j.variables as unknown[])
            .map((v): DraftVariable | null => {
              const o = v as { id?: unknown; label?: unknown; importance?: unknown };
              const id = typeof o.id === "string" ? o.id.trim() : "";
              if (!id) return null;
              const label = typeof o.label === "string" && o.label.trim() ? o.label.trim() : id;
              const importance = lireImportance(o.importance);
              return importance ? { id, label, importance } : { id, label };
            })
            .filter((v): v is DraftVariable => v !== null)
        : [];
      const sections = (j.sections as unknown[])
        .map((sec) => {
          const o = sec as { heading?: unknown; content?: unknown };
          return {
            heading: typeof o.heading === "string" && o.heading.trim() ? o.heading.trim() : undefined,
            content: String(o.content ?? "").trim(),
          };
        })
        .filter((sec) => sec.content);
      if (sections.length > 0) {
        return {
          title: typeof j.title === "string" && j.title.trim() ? j.title.trim() : title.toUpperCase(),
          variables,
          sections,
        };
      }
    }
  } catch {
    /* repli ci-dessous */
  }
  return { title: title.toUpperCase(), variables: [], sections: [{ content: out.trim() }] };
}

/** Étape 2 (parcours guidé) : rédaction depuis les réponses. 1 rédaction = 1 crédit. */
export async function generateContractDraft(
  title: string,
  answers: { question: string; answer: string }[],
  includeRgpd = true
): Promise<ContractDraft> {
  const out = await callGenerator("generate-draft", { mode: "questions", title, answers, parties: [], includeRgpd });
  return parseDraft(out, title);
}

/** Étape 2 (« Générer maintenant ») : rédaction directe depuis l'intitulé. 1 rédaction = 1 crédit. */
export async function generateContractDraftFromBrief(
  title: string,
  brief: string,
  includeRgpd = true
): Promise<ContractDraft> {
  const out = await callGenerator("generate-draft", {
    mode: "brief",
    title,
    brief: brief.trim() || title,
    attachments: [],
    parties: [],
    includeRgpd,
  });
  return parseDraft(out, title);
}

/* ------------------- Rédaction reçue au fil de l'eau ------------------- */

/** Ce qui est déjà lisible d'un contrat en cours de rédaction. */
export interface PartialDraft {
  title?: string;
  variables: DraftVariable[];
  /** Articles entièrement écrits (le dernier, encore en cours, n'y figure pas). */
  sections: { heading?: string; content: string }[];
}

/**
 * Parcourt un tableau JSON à partir de son « [ » et renvoie le texte de chaque
 * objet complet, plus un indicateur de fermeture du tableau. Tient compte des
 * chaînes et des caractères échappés : une accolade dans un article ne compte pas.
 */
function scanArray(text: string, open: number): { objects: string[]; closed: boolean } {
  const objects: string[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = open + 1; i < text.length; i += 1) {
    const c = text.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === "}") {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        objects.push(text.slice(start, i + 1));
        start = -1;
      }
    } else if (c === "]" && depth === 0) {
      return { objects, closed: true };
    }
  }
  return { objects, closed: false };
}

function arrayAfterKey(text: string, key: string): { objects: string[]; closed: boolean } | null {
  const at = text.indexOf(`"${key}"`);
  if (at === -1) return null;
  const open = text.indexOf("[", at);
  return open === -1 ? null : scanArray(text, open);
}

/** Lit ce qui est déjà complet dans le JSON du contrat reçu jusqu'ici. */
export function readPartialDraft(text: string): PartialDraft {
  const out: PartialDraft = { variables: [], sections: [] };
  const title = /"title"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
  if (title) {
    try {
      out.title = String(JSON.parse(title[1])).trim() || undefined;
    } catch {
      /* titre encore incomplet */
    }
  }
  const parse = (found: { objects: string[] } | null): Record<string, unknown>[] =>
    (found ? found.objects : [])
      .map((json) => {
        try {
          return JSON.parse(json) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((o): o is Record<string, unknown> => o !== null);

  const variables = arrayAfterKey(text, "variables");
  // Les libellés ne servent qu'une fois la liste des champs entièrement reçue.
  if (variables && variables.closed) {
    parse(variables).forEach((o) => {
      const id = typeof o.id === "string" ? o.id.trim() : "";
      if (!id) return;
      const label = typeof o.label === "string" && o.label.trim() ? o.label.trim() : id;
      const importance = lireImportance(o.importance);
      out.variables.push(importance ? { id, label, importance } : { id, label });
    });
  }
  parse(arrayAfterKey(text, "sections")).forEach((o) => {
    const content = String(o.content ?? "").trim();
    if (!content) return;
    const heading = typeof o.heading === "string" && o.heading.trim() ? o.heading.trim() : undefined;
    out.sections.push({ heading, content });
  });
  return out;
}

/** Marque posée par le relais quand la rédaction s'interrompt en route. */
const MARQUE_INTERRUPTION = "[[LUMEN_REDACTION_INTERROMPUE]]";

/** La rédaction s'est interrompue après avoir commencé : une partie du contrat a pu être insérée. */
export class DraftInterruptedError extends Error {
  constructor(message?: string) {
    super(message);
    // Compilation ES5 : sans cette ligne, `instanceof DraftInterruptedError` est toujours faux.
    Object.setPrototypeOf(this, DraftInterruptedError.prototype);
  }
}

/**
 * Rédaction d'un contrat reçue au fur et à mesure que l'IA l'écrit : `onProgress`
 * est appelé à chaque nouvel article complet. Même demande que la rédaction en
 * un bloc (mêmes consignes, même modèle) — seule la livraison change.
 * Si le relais ne connaît pas encore cette route, ou si le navigateur ne sait
 * pas lire une réponse par morceaux, la rédaction arrive d'un coup, comme avant.
 * 1 rédaction = 1 crédit, décompté seulement si elle va au bout.
 */
export async function streamContractDraft(
  title: string,
  payload: { mode: "questions"; answers: { question: string; answer: string }[] } | { mode: "brief"; brief: string },
  includeRgpd: boolean,
  onProgress: (partial: PartialDraft) => void
): Promise<ContractDraft> {
  const body =
    payload.mode === "questions"
      ? { mode: "questions", title, answers: payload.answers, parties: [], includeRgpd }
      : { mode: "brief", title, brief: payload.brief.trim() || title, attachments: [], parties: [], includeRgpd };

  const enUnBloc = async (): Promise<ContractDraft> => parseDraft(await callGenerator("generate-draft", body), title);

  const headers: Record<string, string> = { "Content-Type": "application/json", ...CLIENT_SOURCE_HEADER };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${PROXY_BASE}/api/template/generate-draft-stream`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  } catch {
    return enUnBloc(); // la route habituelle a son propre second essai et ses messages
  }
  if (response.status === 404) return enUnBloc(); // relais pas encore à jour
  if (response.status === 401) {
    clearToken();
    throw new AuthError("Session expirée — reconnectez-vous.");
  }
  if (response.status === 402) {
    const data = (await response.json().catch(() => ({}))) as { message?: string };
    throw new QuotaExceededError(
      data.message || "Quota de votre offre épuisé. Passez à un plan supérieur sur app.lumenjuris.com."
    );
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(data.message || "Service IA momentanément indisponible");
  }

  let full = "";
  const reader = response.body && typeof response.body.getReader === "function" ? response.body.getReader() : null;
  if (!reader || typeof TextDecoder === "undefined") {
    full = await response.text();
  } else {
    const decoder = new TextDecoder();
    let known = -1; // -1 : même le titre n'a pas encore été signalé
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      full += decoder.decode(value, { stream: true });
      const partial = readPartialDraft(full);
      // Signalé dès que le titre est lisible, puis à chaque nouvel article.
      if (partial.sections.length > known && (known >= 0 || partial.title || partial.sections.length > 0)) {
        known = partial.sections.length;
        onProgress(partial);
      }
    }
    full += decoder.decode();
  }

  if (full.indexOf(MARQUE_INTERRUPTION) !== -1) {
    throw new DraftInterruptedError("La rédaction s'est interrompue avant la fin. Aucun crédit n'a été décompté : relancez-la.");
  }
  return parseDraft(full, title);
}

/* ============================ Chat juridique ============================
 * Le même que la page « Chat juridique » de la plateforme : même route, même
 * modèle, même historique. Le contexte du modèle est fixé par le relais.
 * ====================================================================== */

export interface ChatMessage {
  role: "user" | "bot" | "error";
  text: string;
}

export interface ChatConversation {
  id: string;
  title: string;
  createdAt: string;
  messages: ChatMessage[];
}

function lireConversations(value: unknown): ChatConversation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (c): c is ChatConversation =>
      Boolean(c) && typeof (c as ChatConversation).id === "string" && Array.isArray((c as ChatConversation).messages)
  );
}

/** Conversations enregistrées sur le compte (les plus récentes d'abord). */
export async function fetchChatHistory(): Promise<ChatConversation[]> {
  const data = await get<{ conversations?: unknown }>("/api/chat-history");
  return lireConversations(data.conversations);
}

/**
 * Enregistre une conversation sur le compte. L'historique est relu juste avant
 * et seule cette conversation y est ajoutée ou remplacée : celles ouvertes
 * entre-temps sur le site ne sont pas écrasées.
 */
export async function saveChatConversation(conversation: ChatConversation): Promise<void> {
  const others = (await fetchChatHistory()).filter((c) => c.id !== conversation.id);
  await request("PUT", "/api/chat-history", { conversations: [conversation].concat(others) });
}

/** Pose une question au chat juridique, avec les échanges précédents de la conversation. */
export async function askLegalChat(message: string, history: ChatMessage[]): Promise<string> {
  const data = await post<{ response?: string }>("/api/openai/chat-juridique", {
    message,
    model: "gpt-5.4-nano",
    history: history
      .filter((m) => m.role === "user" || m.role === "bot")
      .map((m) => ({ role: m.role === "bot" ? "assistant" : "user", content: m.text })),
  });
  if (!data.response) throw new Error("Le service n'a pas renvoyé de réponse. Réessayez.");
  return data.response;
}
