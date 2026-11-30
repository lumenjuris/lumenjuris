import { request } from "./lumenService";
import { ContractDraft, TemplateField, TemplateMeta, TemplateStructure } from "./types";

/**
 * Modèles de contrat de l'utilisateur — les MÊMES routes que « Importer un
 * modèle » et « Bibliothèque de modèles » de la plateforme
 * (front/DashboardComponents/Generateur.tsx) :
 *  - POST /api/template/import/{warmup,prepare,analyse,finalize} → import d'un document ;
 *  - GET / PUT / DELETE /api/template[/:id]                      → bibliothèque.
 * Dans Word, le document importé est celui qui est ouvert.
 */

interface Envelope<T> {
  success?: boolean;
  message?: string;
  data?: T;
}

async function unwrap<T>(call: Promise<Envelope<T>>, fallback: string): Promise<T> {
  const payload = await call;
  if (!payload || !payload.success || payload.data === undefined) throw new Error(payload?.message || fallback);
  return payload.data;
}

/* ------------------------------- Bibliothèque ------------------------------- */

export function listTemplates(): Promise<TemplateMeta[]> {
  return unwrap(request<Envelope<TemplateMeta[]>>("GET", "/api/template"), "Impossible de charger vos modèles.");
}

export function getTemplate(id: string): Promise<{ meta: TemplateMeta; structure: TemplateStructure }> {
  return unwrap(
    request<Envelope<{ meta: TemplateMeta; structure: TemplateStructure }>>("GET", `/api/template/${encodeURIComponent(id)}`),
    "Modèle introuvable."
  );
}

export async function deleteTemplate(id: string): Promise<void> {
  await request<unknown>("DELETE", `/api/template/${encodeURIComponent(id)}`);
}

/* ---------------------------------- Import ---------------------------------- */

/** Document lu et découpé par le relais ; renvoyé tel quel aux étapes suivantes. */
type PreparedDocument = unknown;
type AnalysisPart = { first: number; last: number };
type PartExtraction = unknown;

/** Réveille le service qui lira le fichier (il s'endort sans visite). */
export function warmupImport(): void {
  request<unknown>("POST", "/api/template/import/warmup", {}).catch(() => {
    /* best-effort */
  });
}

/** Une partie analysée, avec un second essai ; null si les deux échouent. */
async function analysePart(document: PreparedDocument, part: AnalysisPart): Promise<PartExtraction | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { extraction } = await unwrap(
        request<Envelope<{ extraction: PartExtraction }>>("POST", "/api/template/import/analyse", { document, part }),
        "Analyse échouée"
      );
      return extraction;
    } catch {
      /* second essai */
    }
  }
  return null;
}

export interface ImportResult {
  meta: TemplateMeta;
  structure: TemplateStructure;
  /** Vrai si une partie du document n'a pas pu être analysée. */
  incomplete: boolean;
}

/**
 * Importe un document Word comme modèle : lecture, repérage des champs par
 * l'IA (toutes les parties en même temps), puis enregistrement.
 * 1 import = 1 crédit « generatorImport », décompté à l'enregistrement.
 */
export async function importTemplate(
  fileBase64: string,
  filename: string,
  name: string,
  onProgress: (done: number, total: number) => void
): Promise<ImportResult> {
  const prepared = await unwrap(
    request<Envelope<{ document: PreparedDocument; parts: AnalysisPart[] }>>("POST", "/api/template/import/prepare", {
      fileBase64,
      filename,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
    "Lecture du document impossible."
  );
  const { document, parts } = prepared;

  let done = 0;
  onProgress(0, parts.length);
  const extractions = await Promise.all(
    parts.map(async (part) => {
      const extraction = await analysePart(document, part);
      done += 1;
      onProgress(done, parts.length);
      return extraction;
    })
  );
  const failed = extractions.filter((e) => e === null).length;
  if (parts.length > 0 && failed === parts.length) throw new Error("L'analyse du document a échoué. Réessayez.");

  const finalized = await unwrap(
    request<Envelope<{ meta: TemplateMeta; structure: TemplateStructure }>>("POST", "/api/template/import/finalize", {
      fileBase64,
      filename,
      name,
      document,
      extractions,
    }),
    "Enregistrement du modèle impossible."
  );
  return { ...finalized, incomplete: failed > 0 };
}

/* ------------------------------ Champs du modèle ------------------------------ */

/** <<NOM|texte d'origine>>, <<NOM>> ou {{NOM}} (ancien format). */
const MARKER_RE = /<<([A-Za-z0-9_]+)\|([\s\S]*?)>>|<<([A-Za-z0-9_]+)>>|\{\{([A-Za-z0-9_]+)\}\}/g;

/** NOM_DE_LA_SOCIETE → « Nom de la societe ». */
function humanize(name: string): string {
  const lower = name.toLowerCase().replace(/_/g, " ").trim();
  return lower ? lower.charAt(0).toUpperCase() + lower.slice(1) : name;
}

/** Emplacement vide d'un modèle vierge (« .... », « ____ », « [à compléter] ») : pas une vraie valeur. */
const isBlank = (text: string): boolean => /…|\.\s?\.\s?\.|_{3,}|^\[.*\]$/.test(text.trim());

/** Champs du modèle, dans l'ordre du document. */
export function listFields(structure: TemplateStructure): TemplateField[] {
  const fields: TemplateField[] = [];
  const byName: Record<string, TemplateField> = {};
  (structure.sections ?? []).forEach((section) =>
    (section.clauses ?? []).forEach((clause) => {
      (clause.content ?? "").replace(MARKER_RE, (match: string, n1?: string, original?: string, n3?: string, n4?: string) => {
        const name = n1 ?? n3 ?? n4 ?? "";
        if (!name) return match;
        let field = byName[name];
        if (!field) {
          const def = (structure.variableDefs ?? []).find((d) => d.name === name);
          field = { name, label: def?.label || humanize(name), original: "", occurrences: 0 };
          byName[name] = field;
          fields.push(field);
        }
        field.occurrences += 1;
        const text = (original ?? "").trim();
        if (!field.original && text && !isBlank(text)) field.original = text;
        return match;
      });
    })
  );
  return fields;
}

/**
 * Ne garde comme champs que ceux retenus par l'utilisateur : les autres
 * redeviennent du texte ordinaire (leur texte d'origine).
 */
export function keepFields(structure: TemplateStructure, kept: string[]): TemplateStructure {
  const isKept = (name: string) => kept.indexOf(name) !== -1;
  return {
    ...structure,
    detectedVariables: kept,
    sections: (structure.sections ?? []).map((section) => ({
      ...section,
      clauses: (section.clauses ?? []).map((clause) => ({
        ...clause,
        content: (clause.content ?? "").replace(/<<([A-Za-z0-9_]+)\|([\s\S]*?)>>/g, (match: string, name: string, text: string) =>
          isKept(name) ? match : text
        ),
        variables: (clause.variables ?? []).filter(isKept),
      })),
    })),
  };
}

/** Enregistre la structure relue (champs retenus) d'un modèle déjà importé. */
export async function saveTemplateStructure(id: string, structure: TemplateStructure): Promise<void> {
  await request<unknown>("PUT", `/api/template/${encodeURIComponent(id)}`, { structure });
}

/**
 * Convertit un modèle en contrat à insérer : un titre, un article par section,
 * les champs sous la forme {{NOM}} attendue par insertContract.
 */
export function templateToDraft(meta: TemplateMeta, structure: TemplateStructure): ContractDraft {
  const toVariables = (content: string): string =>
    (content ?? "").replace(MARKER_RE, (_match: string, n1?: string, _original?: string, n3?: string, n4?: string) => `{{${n1 ?? n3 ?? n4}}}`);

  const sections = (structure.sections ?? [])
    .map((section) => ({
      heading: section.title?.trim() || undefined,
      content: (section.clauses ?? [])
        .map((clause) => (clause.title?.trim() ? `${clause.title.trim()}\n` : "") + toVariables(clause.content))
        .join("\n\n")
        .trim(),
    }))
    .filter((section) => section.content);

  return {
    title: (meta.name || "Contrat").toUpperCase(),
    variables: listFields(structure).map((field) => ({ id: field.name, label: field.label })),
    sections: sections.length > 0 ? sections : [{ content: "[Contenu du contrat]" }],
  };
}
