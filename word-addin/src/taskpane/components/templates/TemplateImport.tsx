import * as React from "react";
import StatusMessage, { Status } from "../common/StatusMessage";
import { AuthError, QuotaExceededError } from "../../core/lumenService";
import { TemplateField, TemplateMeta, TemplateStructure } from "../../core/types";
import { importTemplate, keepFields, listFields, saveTemplateStructure, warmupImport } from "../../core/templateService";
import { getDocumentAsDocxBase64, getDocumentFilename } from "../../core/wordDocument";

/**
 * « Importer un modèle » de la plateforme, adapté à Word : le document importé
 * est celui qui est ouvert, il n'y a pas de fichier à déposer.
 *  form    — nom du modèle ;
 *  working — lecture du document puis repérage des champs par l'IA ;
 *  review  — champs repérés, à conserver ou non ;
 *  done    — modèle enregistré dans la bibliothèque.
 */
type Step = "form" | "working" | "review" | "done";

interface Props {
  onSessionExpired: (notice: Status) => void;
  /** Ouvre la bibliothèque (« Mes modèles »). */
  onOpenLibrary: () => void;
}

/** « contrat_prestation-v2.docx » → « contrat prestation v2 ». */
const nameFromFilename = (filename: string): string =>
  filename
    .replace(/\.[^/.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const TemplateImport: React.FC<Props> = ({ onSessionExpired, onOpenLibrary }) => {
  const [step, setStep] = React.useState<Step>("form");
  const [name, setName] = React.useState(() => {
    const fromFile = nameFromFilename(getDocumentFilename());
    return fromFile === "Document Word" ? "" : fromFile;
  });
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null);
  const [meta, setMeta] = React.useState<TemplateMeta | null>(null);
  const [structure, setStructure] = React.useState<TemplateStructure | null>(null);
  const [incomplete, setIncomplete] = React.useState(false);
  const [kept, setKept] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [status, setStatus] = React.useState<Status | null>(null);
  // Invalide les réponses d'un import abandonné (retour arrière).
  const runId = React.useRef(0);

  // Réveille le service de lecture pendant que l'utilisateur nomme son modèle.
  React.useEffect(() => warmupImport(), []);

  const fields: TemplateField[] = React.useMemo(() => (structure ? listFields(structure) : []), [structure]);

  const handleError = (error: unknown, fallback: string): void => {
    if (error instanceof AuthError) {
      onSessionExpired({ kind: "warn", text: "Votre session a expiré. Reconnectez-vous pour continuer." });
      return;
    }
    if (error instanceof QuotaExceededError) {
      setStatus({ kind: "warn", text: error.message });
      return;
    }
    setStatus({ kind: "err", text: error instanceof Error && error.message ? error.message : fallback });
  };

  const start = async () => {
    const id = ++runId.current;
    setStatus(null);
    setProgress(null);
    setStep("working");
    try {
      const fileBase64 = await getDocumentAsDocxBase64();
      const result = await importTemplate(fileBase64, getDocumentFilename(), name.trim(), (done, total) => {
        if (runId.current === id) setProgress({ done, total });
      });
      if (runId.current !== id) return;
      setMeta(result.meta);
      setStructure(result.structure);
      setIncomplete(result.incomplete);
      setKept(listFields(result.structure).map((field) => field.name));
      setStep("review");
    } catch (error) {
      if (runId.current !== id) return;
      setStep("form");
      handleError(error, "L'import du document a échoué. Réessayez.");
    }
  };

  const toggle = (fieldName: string) =>
    setKept((prev) => (prev.indexOf(fieldName) !== -1 ? prev.filter((n) => n !== fieldName) : [...prev, fieldName]));

  const save = async () => {
    if (!meta || !structure) return;
    setSaving(true);
    setStatus(null);
    try {
      // Rien à réécrire si tous les champs repérés sont conservés.
      if (kept.length !== fields.length) await saveTemplateStructure(meta.id, keepFields(structure, kept));
      setStep("done");
    } catch (error) {
      handleError(error, "L'enregistrement du modèle a échoué. Réessayez.");
    } finally {
      setSaving(false);
    }
  };

  const restart = () => {
    runId.current += 1;
    setStep("form");
    setMeta(null);
    setStructure(null);
    setKept([]);
    setStatus(null);
  };

  /* ---------- Nom du modèle ---------- */
  if (step === "form") {
    return (
      <div className="lj-auth-card">
        <h3>Importer un modèle</h3>
        <p className="lj-muted" style={{ margin: "0 0 10px" }}>
          Le document ouvert devient un modèle réutilisable : l'IA repère les éléments qui changent d'un contrat
          à l'autre (noms, dates, montants) et en fait des champs à remplir.
        </p>
        <label className="lj-label" htmlFor="lj-tpl-name">
          Nom du modèle
        </label>
        <input
          id="lj-tpl-name"
          className="lj-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ex : Contrat de prestation — clients PME"
        />
        <button type="button" className="lj-btn-brand" disabled={name.trim().length < 3} onClick={() => void start()}>
          Importer le document ouvert
        </button>
        <p className="lj-muted" style={{ margin: "8px 0 0" }}>
          Votre document n'est pas modifié. 1 import = 1 crédit de votre offre.
        </p>
        <StatusMessage status={status} />
      </div>
    );
  }

  /* ---------- Lecture + repérage des champs ---------- */
  if (step === "working") {
    const percent = progress && progress.total > 0 ? Math.max(10, Math.round((progress.done / progress.total) * 100)) : 10;
    return (
      <div className="lj-auth-card" style={{ textAlign: "center" }}>
        <div className="lj-spinner" aria-hidden="true" />
        <p className="lj-muted" style={{ margin: "10px 0 8px" }}>
          {!progress
            ? "Lecture du document…"
            : progress.done < progress.total
              ? "L'IA repère les champs du contrat…"
              : "Enregistrement du modèle…"}
        </p>
        <div className="lj-progress">
          <div style={{ width: `${percent}%` }} />
        </div>
        <button type="button" className="lj-logout" style={{ marginTop: 10 }} onClick={restart}>
          ‹ Annuler
        </button>
      </div>
    );
  }

  /* ---------- Champs repérés ---------- */
  if (step === "review") {
    return (
      <div className="lj-auth-card">
        <p className="lj-gen-kicker">Modèle importé</p>
        <h3>{meta?.name}</h3>
        <p className="lj-muted" style={{ margin: "0 0 8px" }}>
          {fields.length === 0
            ? "Aucun champ repéré : le modèle reprend le texte du document tel quel."
            : `${fields.length} champ${fields.length > 1 ? "s" : ""} repéré${fields.length > 1 ? "s" : ""}. Décochez ceux qui doivent rester du texte fixe.`}
        </p>
        {incomplete && (
          <div className="lj-status warn">
            Une partie du document n'a pas pu être analysée : certains champs peuvent manquer.
          </div>
        )}
        <div className="lj-tpl-fields">
          {fields.map((field) => (
            <label key={field.name} className="lj-tpl-field">
              <input
                type="checkbox"
                checked={kept.indexOf(field.name) !== -1}
                onChange={() => toggle(field.name)}
                disabled={saving}
              />
              <span>
                <strong>{field.label}</strong>
                {field.original && <small>Dans le document : « {field.original} »</small>}
                {field.occurrences > 1 && <small>{field.occurrences} emplacements</small>}
              </span>
            </label>
          ))}
        </div>
        <button type="button" className="lj-btn-brand" disabled={saving} onClick={() => void save()}>
          {saving ? "Enregistrement…" : "Enregistrer le modèle"}
        </button>
        <StatusMessage status={status} />
      </div>
    );
  }

  /* ---------- Terminé ---------- */
  return (
    <div className="lj-auth-card">
      <h3>Modèle enregistré</h3>
      <div className="lj-status ok">« {meta?.name} » est dans votre bibliothèque de modèles.</div>
      <p className="lj-muted" style={{ margin: "8px 0 10px" }}>
        Vous le retrouvez ici, dans « Mes modèles », et sur app.lumenjuris.com.
      </p>
      <button type="button" className="lj-btn-brand" onClick={onOpenLibrary}>
        Voir mes modèles
      </button>
    </div>
  );
};

export default TemplateImport;
