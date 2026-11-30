import * as React from "react";
import VariablesForm from "../contractGeneration/VariablesForm";
import StatusMessage, { Status } from "../common/StatusMessage";
import { AuthError } from "../../core/lumenService";
import { ContractDraft, TemplateMeta } from "../../core/types";
import { deleteTemplate, getTemplate, listFields, listTemplates, templateToDraft } from "../../core/templateService";
import { insertContract } from "../../core/wordDocument";

/**
 * « Bibliothèque de modèles » de la plateforme, adaptée à Word : utiliser un
 * modèle insère le contrat dans le document au lieu d'ouvrir l'éditeur.
 *  list — modèles de l'utilisateur ;
 *  fill — champs du modèle choisi, puis insertion ;
 *  done — contrat inséré.
 */
type Step = "list" | "fill" | "done";

interface Props {
  onSessionExpired: (notice: Status) => void;
  /** Ouvre « Importer un modèle ». */
  onImport: () => void;
}

const formatDate = (iso: string): string => {
  const date = new Date(iso);
  return isNaN(date.getTime()) ? "" : date.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
};

const TemplateLibrary: React.FC<Props> = ({ onSessionExpired, onImport }) => {
  const [step, setStep] = React.useState<Step>("list");
  const [templates, setTemplates] = React.useState<TemplateMeta[] | null>(null);
  const [query, setQuery] = React.useState("");
  const [openingId, setOpeningId] = React.useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<ContractDraft | null>(null);
  const [hints, setHints] = React.useState<Record<string, string>>({});
  const [inserting, setInserting] = React.useState(false);
  const [status, setStatus] = React.useState<Status | null>(null);

  const handleError = (error: unknown, fallback: string): void => {
    if (error instanceof AuthError) {
      onSessionExpired({ kind: "warn", text: "Votre session a expiré. Reconnectez-vous pour continuer." });
      return;
    }
    setStatus({ kind: "err", text: error instanceof Error && error.message ? error.message : fallback });
  };

  const load = React.useCallback(() => {
    let cancelled = false;
    setTemplates(null);
    listTemplates()
      .then((items) => !cancelled && setTemplates(items))
      .catch((error) => {
        if (cancelled) return;
        setTemplates([]);
        handleError(error, "Impossible de charger vos modèles.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => load(), [load]);

  const use = async (template: TemplateMeta) => {
    setStatus(null);
    setOpeningId(template.id);
    try {
      const { meta, structure } = await getTemplate(template.id);
      const examples: Record<string, string> = {};
      listFields(structure).forEach((field) => {
        if (field.original) examples[field.name] = field.original;
      });
      setHints(examples);
      setDraft(templateToDraft(meta, structure));
      setStep("fill");
    } catch (error) {
      handleError(error, "Impossible d'ouvrir ce modèle.");
    } finally {
      setOpeningId(null);
    }
  };

  const remove = async (id: string) => {
    setStatus(null);
    try {
      await deleteTemplate(id);
      setTemplates((prev) => (prev ?? []).filter((t) => t.id !== id));
    } catch (error) {
      handleError(error, "La suppression a échoué.");
    } finally {
      setConfirmDeleteId(null);
    }
  };

  const handleInsert = async (values: Record<string, string>) => {
    if (!draft) return;
    setInserting(true);
    setStatus(null);
    try {
      const { remaining } = await insertContract(draft, values);
      setStep("done");
      setStatus(
        remaining > 0
          ? { kind: "ok", text: `Contrat inséré. ${remaining} champ${remaining > 1 ? "s" : ""} à compléter, repéré${remaining > 1 ? "s" : ""} entre crochets.` }
          : { kind: "ok", text: "Contrat inséré dans le document." }
      );
    } catch (error) {
      setStatus({ kind: "err", text: `Insertion impossible : ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setInserting(false);
    }
  };

  const backToList = () => {
    setStep("list");
    setDraft(null);
    setStatus(null);
  };

  /* ---------- Champs du modèle choisi ---------- */
  if (step === "fill" && draft) {
    return (
      <>
        <button type="button" className="lj-logout" onClick={backToList} style={{ marginBottom: 6 }}>
          ‹ Mes modèles
        </button>
        <VariablesForm draft={draft} inserting={inserting} onInsert={handleInsert} kicker="Modèle" hints={hints} />
        <StatusMessage status={status} />
      </>
    );
  }

  /* ---------- Contrat inséré ---------- */
  if (step === "done") {
    return (
      <div className="lj-auth-card">
        <h3>Contrat inséré</h3>
        <StatusMessage status={status} />
        <p className="lj-muted" style={{ margin: "8px 0 10px" }}>
          Le contrat a été inséré à l'emplacement du curseur. Vous pouvez ensuite l'analyser depuis « Analyser un
          contrat ».
        </p>
        <button type="button" className="lj-btn-brand" onClick={backToList}>
          Retour à mes modèles
        </button>
      </div>
    );
  }

  /* ---------- Liste ---------- */
  const needle = query.trim().toLowerCase();
  const shown = (templates ?? []).filter(
    (t) => !needle || t.name.toLowerCase().indexOf(needle) !== -1 || (t.contractType ?? "").toLowerCase().indexOf(needle) !== -1
  );

  return (
    <div className="lj-auth-card">
      <h3>Mes modèles</h3>
      <p className="lj-muted" style={{ margin: "0 0 10px" }}>
        Choisissez un modèle : il est inséré à l'emplacement du curseur, avec ses champs à remplir.
      </p>

      {templates && templates.length > 4 && (
        <input className="lj-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un modèle" />
      )}

      {!templates ? (
        <p className="lj-muted">Chargement de vos modèles…</p>
      ) : templates.length === 0 ? (
        <p className="lj-muted">Vous n'avez pas encore de modèle. Importez le document ouvert pour créer le premier.</p>
      ) : shown.length === 0 ? (
        <p className="lj-muted">Aucun modèle ne correspond à « {query.trim()} ».</p>
      ) : (
        shown.map((template) => (
          <div key={template.id} className="lj-tpl-item">
            <div>
              <strong>{template.name}</strong>
              <small>
                {[template.contractType, formatDate(template.updatedAt || template.createdAt)].filter(Boolean).join(" · ")}
              </small>
            </div>
            {confirmDeleteId === template.id ? (
              <div className="lj-tpl-actions">
                <span className="lj-muted">Supprimer ce modèle ?</span>
                <button type="button" className="lj-btn secondary small" onClick={() => void remove(template.id)}>
                  Oui, supprimer
                </button>
                <button type="button" className="lj-logout" onClick={() => setConfirmDeleteId(null)}>
                  Annuler
                </button>
              </div>
            ) : (
              <div className="lj-tpl-actions">
                <button
                  type="button"
                  className="lj-btn-brand lj-tpl-use"
                  disabled={openingId !== null}
                  onClick={() => void use(template)}
                >
                  {openingId === template.id ? "Ouverture…" : "Utiliser"}
                </button>
                <button type="button" className="lj-logout" onClick={() => setConfirmDeleteId(template.id)}>
                  Supprimer
                </button>
              </div>
            )}
          </div>
        ))
      )}

      <button type="button" className="lj-choice" style={{ marginTop: 10, marginBottom: 0 }} onClick={onImport}>
        <span>
          <strong>Importer un modèle</strong>
          <small>Transformer le document ouvert en modèle réutilisable.</small>
        </span>
        <span aria-hidden="true">›</span>
      </button>
      <StatusMessage status={status} />
    </div>
  );
};

export default TemplateLibrary;
