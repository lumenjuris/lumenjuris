import * as React from "react";
import { ContractDraft, DraftVariable } from "../../core/types";

interface Props {
  draft: ContractDraft;
  inserting: boolean;
  onInsert: (values: Record<string, string>) => void;
  /** Petit titre au-dessus du nom du contrat (« Contrat rédigé » par défaut). */
  kicker?: string;
  /** Exemple affiché dans un champ vide (ex. la valeur du document d'origine d'un modèle). */
  hints?: Record<string, string>;
  /** Valeurs tenues par le parent (préremplissage) ; sinon le formulaire les garde lui-même. */
  values?: Record<string, string>;
  onValuesChange?: (values: Record<string, string>) => void;
  /** Libellés du bouton (par défaut : insertion dans le document). */
  submitLabel?: string;
  busyLabel?: string;
  /** Phrase d'aide sous le titre. */
  help?: string;
}

const GROUPES: { key: "obligatoire" | "recommande" | "optionnel"; label: string }[] = [
  { key: "obligatoire", label: "À compléter" },
  { key: "recommande", label: "Recommandé" },
  { key: "optionnel", label: "Facultatif" },
];

/**
 * Champs du contrat ({{variables}}) à compléter avant insertion. Tout est
 * facultatif ici : un champ laissé vide est inséré « [Libellé] », surligné,
 * pour être complété directement dans Word.
 */
const VariablesForm: React.FC<Props> = ({
  draft,
  inserting,
  onInsert,
  kicker = "Contrat rédigé",
  hints,
  values: controlled,
  onValuesChange,
  submitLabel = "Insérer dans le document",
  busyLabel = "Insertion…",
  help = "Remplissez ce que vous savez déjà. Les champs vides resteront repérés entre crochets dans le document.",
}) => {
  const [own, setOwn] = React.useState<Record<string, string>>({});
  const values = controlled ?? own;
  const setValues = (update: (prev: Record<string, string>) => Record<string, string>) => {
    const next = update(values);
    if (onValuesChange) onValuesChange(next);
    else setOwn(next);
  };
  // Deux formulaires peuvent coexister (rédaction gardée en mémoire + modèle
  // affiché) : chaque champ a un identifiant propre à son formulaire.
  const formId = React.useId();
  const [showOptional, setShowOptional] = React.useState(false);

  const byGroup = (key: string): DraftVariable[] =>
    draft.variables.filter((v) => (v.importance ?? "obligatoire") === key);

  return (
    <div className="lj-auth-card">
      <p className="lj-gen-kicker">{kicker}</p>
      <h3>{draft.title}</h3>
      <p className="lj-muted" style={{ margin: "0 0 6px" }}>
        {draft.sections.length} article{draft.sections.length > 1 ? "s" : ""}
        {draft.variables.length > 0 && ` · ${draft.variables.length} champ${draft.variables.length > 1 ? "s" : ""} à compléter`}
      </p>

      {draft.variables.length > 0 && (
        <p className="lj-muted" style={{ margin: "0 0 8px" }}>
          {help}
        </p>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onInsert(values);
        }}
      >
        {GROUPES.map((groupe) => {
          const vars = byGroup(groupe.key);
          if (vars.length === 0) return null;
          const collapsed = groupe.key === "optionnel" && !showOptional;
          return (
            <fieldset key={groupe.key} className="lj-gen-group">
              <legend>
                {groupe.label} ({vars.length})
              </legend>
              {collapsed ? (
                <button type="button" className="lj-logout" onClick={() => setShowOptional(true)}>
                  Afficher les champs facultatifs
                </button>
              ) : (
                vars.map((v) => (
                  <div key={v.id}>
                    <label className="lj-label" htmlFor={`lj-var-${formId}-${v.id}`}>
                      {v.label}
                    </label>
                    <input
                      id={`lj-var-${formId}-${v.id}`}
                      className="lj-input"
                      value={values[v.id] ?? ""}
                      placeholder={hints?.[v.id] ? `Ex : ${hints[v.id]}` : undefined}
                      onChange={(e) => setValues((prev) => ({ ...prev, [v.id]: e.target.value }))}
                      disabled={inserting}
                    />
                  </div>
                ))
              )}
            </fieldset>
          );
        })}

        <button className="lj-btn-brand" type="submit" disabled={inserting}>
          {inserting ? busyLabel : submitLabel}
        </button>
      </form>
    </div>
  );
};

export default VariablesForm;
