import * as React from "react";
import { AnalysisContext } from "../../core/types";
import { DEFAULT_CONTEXT, detectContract } from "../../core/lumenService";
import StatusMessage, { Status } from "../common/StatusMessage";

interface Props {
  documentText: string;
  analyzing: boolean;
  status: Status | null;
  onSubmit: (context: AnalysisContext) => void;
  /**
   * Contexte de la dernière analyse de CE document : le formulaire le reprend
   * tel quel, sans redemander à l'IA de reconnaître le contrat (elle répondrait
   * la même chose et écraserait ce que l'utilisateur avait corrigé).
   */
  initialContext?: AnalysisContext;
}

/** Placeholder adaptatif de la mission — repris du formulaire plateforme. */
function getMissionPlaceholder(contractType: string): string {
  const type = contractType.toLowerCase();
  if (type.includes("bail") || type.includes("location")) {
    return "Ex: Vérifier les charges cachées, protéger mes droits de locataire, analyser le dépôt de garantie...";
  }
  if (type.includes("travail") || type.includes("emploi")) {
    return "Ex: Vérifier la période d'essai, analyser les clauses de non-concurrence, négocier le télétravail...";
  }
  if (type.includes("vente") || type.includes("achat")) {
    return "Ex: Vérifier les garanties, analyser les conditions de livraison, négocier les délais...";
  }
  if (type.includes("prestation") || type.includes("service")) {
    return "Ex: Vérifier les livrables, analyser les pénalités de retard, clarifier la propriété intellectuelle...";
  }
  return "Ex: vérifier la conformité légale, protéger vos intérêts, identifier les risques...";
}

/**
 * Écran d'accueil = contexte d'analyse (réplique du formulaire contextuel de
 * la plateforme). Tous les champs sont présentés directement, pré-remplis par
 * l'IA (/api/analyzer/detect-contract) dès l'ouverture, puis l'analyse se lance ici même.
 */
const AnalysisForm: React.FC<Props> = ({ documentText, analyzing, status, onSubmit, initialContext }) => {
  const [context, setContext] = React.useState<AnalysisContext>(() => ({ ...(initialContext ?? DEFAULT_CONTEXT) }));
  const [detecting, setDetecting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Lu au moment où le document change : tant qu'un contexte est fourni pour
  // ce document, la détection n'est pas relancée.
  const contextRestored = React.useRef(false);
  contextRestored.current = Boolean(initialContext);

  const isEquitable = context.interestOrientation === "balanced";

  // Numéro de la dernière détection : une réponse plus ancienne est ignorée.
  const detection = React.useRef(0);

  /** L'IA lit le document et remplit les champs du formulaire (comme la plateforme). */
  const prefill = React.useCallback(() => {
    if (!documentText || documentText.length < 100) {
      setError("Le document est trop court pour être reconnu.");
      return;
    }
    const id = ++detection.current;
    setError(null);
    setDetecting(true);
    detectContract(documentText)
      .then((ai) => {
        if (detection.current !== id) return;
        setContext((prev) => ({
          ...prev,
          contractType: ai.contractType ?? prev.contractType,
          userRole: ai.userRole ?? prev.userRole,
          specificQuestions: ai.specificQuestions ?? prev.specificQuestions,
          mission: ai.mission ?? prev.mission,
          analysisDepth: ai.analysisDepth ?? prev.analysisDepth,
          interestOrientation: ai.interestOrientation ?? prev.interestOrientation,
          legalRegime: ai.legalRegime ?? prev.legalRegime,
          contractObjective: ai.contractObjective ?? prev.contractObjective,
        }));
      })
      .catch(() => {
        if (detection.current === id) setError("Le préremplissage n'a pas abouti. Réessayez ou remplissez les champs.");
      })
      .finally(() => {
        if (detection.current === id) setDetecting(false);
      });
  }, [documentText]);

  // Préremplissage automatique à l'ouverture d'un nouveau document.
  React.useEffect(() => {
    if (!documentText || documentText.length < 100 || contextRestored.current) return undefined;
    prefill();
    return () => {
      detection.current += 1; // document changé : la réponse en cours ne vaut plus
      setDetecting(false);
    };
  }, [documentText, prefill]);

  const handleSubmit = () => {
    // Seul le type de contrat (et la position si non équilibré) est requis :
    // le reste est pré-rempli par l'IA et facultatif, pour lancer sans friction.
    if (!context.contractType.trim()) {
      setError("Indiquez au moins le type de contrat.");
      return;
    }
    if (!isEquitable && !context.userRole.trim()) {
      setError("Indiquez votre position contractuelle.");
      return;
    }
    setError(null);
    onSubmit({
      ...context,
      specificQuestions: context.specificQuestions || "Analyse générale des risques",
      missionContext: context.mission || "Analyse contractuelle",
    });
  };

  return (
    <div className="lj-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h3 style={{ margin: 0 }}>Analyser ce contrat</h3>
        <button type="button" className="lj-btn secondary small" onClick={prefill} disabled={detecting || analyzing}>
          {detecting ? "Préremplissage…" : "Préremplir les champs"}
        </button>
      </div>

      <label className="lj-label">Type de contrat</label>
      <input
        className="lj-input"
        type="text"
        value={context.contractType}
        placeholder="ex: Contrat de travail, Contrat commercial..."
        onChange={(e) => setContext({ ...context, contractType: e.target.value })}
      />

      {!isEquitable && (
        <>
          <label className="lj-label">Votre position contractuelle</label>
          <label className="lj-radio">
            <input
              type="radio"
              name="userRole"
              value="position_favorable"
              checked={context.userRole === "position_favorable"}
              onChange={(e) => setContext({ ...context, userRole: e.target.value, interestOrientation: "assertive" })}
            />
            <span>
              <strong>🏛️ Position favorable</strong> — j&apos;ai l&apos;avantage contractuel
            </span>
          </label>
          <label className="lj-radio">
            <input
              type="radio"
              name="userRole"
              value="position_vulnerable"
              checked={context.userRole === "position_vulnerable"}
              onChange={(e) => setContext({ ...context, userRole: e.target.value, interestOrientation: "defensive" })}
            />
            <span>
              <strong>🛡️ Position vulnérable</strong> — je suis en situation de faiblesse
            </span>
          </label>
        </>
      )}

      <label className="lj-label">🎯 Orientation de l&apos;analyse</label>
      <label className="lj-radio">
        <input
          type="radio"
          name="interestOrientation"
          value="defensive"
          checked={context.interestOrientation === "defensive"}
          onChange={() => setContext({ ...context, interestOrientation: "defensive" })}
        />
        <span>
          <strong>🛡️ Défensif</strong> — protéger mes intérêts, identifier tous les risques
        </span>
      </label>
      <label className="lj-radio">
        <input
          type="radio"
          name="interestOrientation"
          value="balanced"
          checked={context.interestOrientation === "balanced"}
          onChange={() => setContext({ ...context, interestOrientation: "balanced" })}
        />
        <span>
          <strong>⚖️ Équilibré</strong> — analyse objective des deux parties
        </span>
      </label>
      <label className="lj-radio">
        <input
          type="radio"
          name="interestOrientation"
          value="assertive"
          checked={context.interestOrientation === "assertive"}
          onChange={() => setContext({ ...context, interestOrientation: "assertive" })}
        />
        <span>
          <strong>⚡ Assertif</strong> — maximiser mes avantages contractuels
        </span>
      </label>

      <label className="lj-label">
        Régime juridique <span className="lj-muted">(optionnel)</span>
      </label>
      <input
        className="lj-input"
        type="text"
        value={context.legalRegime || ""}
        placeholder="ex: Droit privé – Contrat commercial"
        onChange={(e) => setContext({ ...context, legalRegime: e.target.value })}
      />

      <label className="lj-label">
        Objectif du contrat <span className="lj-muted">(optionnel)</span>
      </label>
      <input
        className="lj-input"
        type="text"
        value={context.contractObjective || ""}
        placeholder="ex: Sécuriser un partenariat"
        onChange={(e) => setContext({ ...context, contractObjective: e.target.value })}
      />

      <label className="lj-label">
        Précisez votre demande <span className="lj-muted">(optionnel)</span>
      </label>
      <textarea
        className="lj-textarea"
        rows={2}
        value={context.mission || ""}
        placeholder={getMissionPlaceholder(context.contractType)}
        onChange={(e) => setContext({ ...context, mission: e.target.value })}
      />

      {error && <div className="lj-status err">{error}</div>}
      <StatusMessage status={status} />

      <button className="lj-btn" onClick={handleSubmit} disabled={analyzing} style={{ marginTop: 10, width: "100%" }}>
        {analyzing ? "Analyse en cours…" : "🔍 Analyser le document"}
      </button>
    </div>
  );
};

export default AnalysisForm;
