import * as React from "react";
import { AnalysisContext, ClauseAI, ClauseRisk, JurisprudenceCase, Recommendation } from "../../core/types";
import { fetchClauseDetail, fetchJurisprudence, fetchRecommendations, askQuestion } from "../../core/lumenService";
import RichText from "../common/RichText";
import { applyRecommendationTracked } from "../../core/wordDocument";
import { cached, ClauseCacheEntry } from "../../core/clauseCache";
import StatusMessage, { Status, TRACKED_OK, TRACKED_UNSUPPORTED } from "../common/StatusMessage";

type Tab = "overview" | "cases" | "question";

interface Props {
  clause: ClauseRisk;
  onClose: () => void;
  onApplied?: (clauseId: string) => void;
  /** Contexte de l'analyse (type de contrat, rôle…) : des recommandations adaptées à la situation. */
  context?: AnalysisContext;
  /** Réponses déjà obtenues pour cette clause pendant l'analyse en cours. */
  cache?: ClauseCacheEntry;
}

const riskBadge = (score: number): { label: string; css: string } =>
  score >= 4
    ? { label: `${score}/5`, css: "high" }
    : score >= 3
      ? { label: `${score}/5`, css: "medium" }
      : { label: `${score}/5`, css: "low" };

/**
 * Fiche détail d'une clause — reprise de la fenêtre modale
 * EnhancedClauseDetail de la plateforme (onglets Aperçu / Jurisprudence /
 * Question), adaptée au volet Word : les recommandations s'appliquent
 * directement dans le document, en suivi des modifications.
 */
const ClauseDetail: React.FC<Props> = ({ clause, onClose, onApplied, context, cache }) => {
  // Sans mémoire fournie : une entrée propre à cette fiche (aucune réutilisation).
  const localEntry = React.useRef<ClauseCacheEntry>({});
  const entry = cache ?? localEntry.current;
  const [tab, setTab] = React.useState<Tab>("overview");
  const [ai, setAi] = React.useState<ClauseAI | null>(null);
  const [recommendations, setRecommendations] = React.useState<Recommendation[] | null>(null);
  const [cases, setCases] = React.useState<JurisprudenceCase[] | null>(null);
  const [casesError, setCasesError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<Status | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [question, setQuestion] = React.useState("");
  const [answer, setAnswer] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);
  const [textExpanded, setTextExpanded] = React.useState(false);

  // Détail IA (problèmes / conseil) + recommandations, comme la modale plateforme.
  React.useEffect(() => {
    let cancelled = false;
    setAi(null);
    setRecommendations(null);
    setCases(null);
    setAnswer(null);
    setStatus(null);

    // Réponses déjà obtenues pour cette clause : reprises telles quelles (voir clauseCache).
    cached(entry, "detail", () => fetchClauseDetail(clause), (detail) => Array.isArray(detail?.issues))
      .then((detail) => !cancelled && setAi(detail))
      .catch((e) => !cancelled && setAi({ ...emptyAI, error: `Détail IA indisponible : ${String(e)}` }));

    cached(entry, "recommendations", () => fetchRecommendations(clause, context), (recos) => recos.length > 0)
      .then((recos) => !cancelled && setRecommendations(recos))
      .catch(() => !cancelled && setRecommendations([]));

    return () => {
      cancelled = true;
    };
  }, [clause.id]);

  // Jurisprudence préchargée dès l'ouverture de la fiche (la recherche
  // hybride Judilibre est longue : autant qu'elle tourne pendant que le
  // juriste lit l'aperçu — l'onglet ⚖️ est souvent prêt au moment du clic).
  // Chaque recherche a son numéro : la réponse d'une recherche remplacée
  // (autre clause, « Réessayer ») est ignorée.
  const casesRun = React.useRef(0);
  // `force` : ignore la réponse en mémoire (boutons « Réessayer »).
  const loadCases = React.useCallback((force = false) => {
    const run = ++casesRun.current;
    setCases(null);
    setCasesError(null);
    cached(entry, "cases", () => fetchJurisprudence(clause), (items) => items.length > 0, force)
      .then((items) => run === casesRun.current && setCases(items))
      .catch((e) => {
        if (run !== casesRun.current) return;
        setCases([]);
        setCasesError(e instanceof Error ? e.message : String(e));
      });
  }, [clause.id]);

  React.useEffect(() => {
    loadCases();
    return () => {
      casesRun.current += 1;
    };
  }, [loadCases]);

  const handleApply = async (clauseText: string) => {
    setBusy(true);
    setStatus(null);
    try {
      const { applied, tracked } = await applyRecommendationTracked(clause.id, clauseText);
      if (!applied) {
        setStatus({
          kind: "warn",
          text: "Clause non retrouvée dans le document (ancrage supprimé ?). Relancez l'analyse puis réessayez.",
        });
      } else {
        setStatus(tracked ? TRACKED_OK : TRACKED_UNSUPPORTED);
        onApplied?.(clause.id);
      }
    } catch (error) {
      setStatus({ kind: "err", text: `Échec de l'application : ${String(error)}` });
    } finally {
      setBusy(false);
    }
  };

  const handleAsk = async () => {
    if (!question.trim()) return;
    setAsking(true);
    setAnswer(null);
    try {
      setAnswer(await askQuestion(clause, question.trim()));
    } catch (error) {
      setAnswer(`Réponse indisponible : ${String(error)}`);
    } finally {
      setAsking(false);
    }
  };

  const badge = riskBadge(clause.riskScore);

  return (
    <div className="lj-detail">
      {/* En-tête (équivalent renderHeader de la modale) */}
      <div className="lj-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
          <button className="lj-btn secondary small" onClick={onClose}>
            ← Retour
          </button>
          <span className={`lj-badge ${badge.css}`}>{badge.label}</span>
        </div>
        <StatusMessage status={status} />
      </div>

      {/* Onglets remontés, juste sous l'en-tête */}
      <nav className="lj-tabs" style={{ marginBottom: 10 }}>
        <button className={`lj-tab ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>
          Aperçu
        </button>
        <button className={`lj-tab ${tab === "cases" ? "active" : ""}`} onClick={() => setTab("cases")}>
          Jurisprudence
        </button>
        <button className={`lj-tab ${tab === "question" ? "active" : ""}`} onClick={() => setTab("question")}>
          Question
        </button>
      </nav>

      {tab === "overview" && (
        <>
          {/* Aperçu du texte exactement surligné dans le document — replié si long. */}
          <div className="lj-card">
            <div className="lj-section-title">📄 Aperçu de la clause</div>
            <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.5, margin: "2px 0 0" }}>
              {textExpanded || clause.content.length <= 220 ? clause.content : `${clause.content.slice(0, 220)}…`}
            </div>
            {clause.content.length > 220 && (
              <button
                className="lj-btn secondary small"
                onClick={() => setTextExpanded(!textExpanded)}
                style={{ marginTop: 8 }}
              >
                {textExpanded ? "▲ Réduire" : "▼ Voir le texte complet"}
              </button>
            )}
          </div>

          {/* Problèmes (issues du ClauseAI) */}
          <div className="lj-card">
            <div className="lj-section-title">⚠️ Problèmes</div>
            {!ai ? (
              <p className="lj-muted">Analyse en cours…</p>
            ) : ai.error ? (
              <p className="lj-muted">{ai.error}</p>
            ) : ai.issues.length ? (
              <ul className="lj-list">
                {ai.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            ) : (
              <p className="lj-muted">Aucun problème identifié.</p>
            )}
            {ai?.advice && (
              <p style={{ marginBottom: 0 }}>
                <strong>Conseil :</strong> {ai.advice}
              </p>
            )}
          </div>

          {/* Recommandations — appliquées au document en suivi des modifications */}
          <div className="lj-card">
            <div className="lj-section-title">💡 Recommandations</div>
            {!recommendations ? (
              <p className="lj-muted">Génération des recommandations…</p>
            ) : recommendations.length === 0 ? (
              <p className="lj-muted">Aucune recommandation générée.</p>
            ) : (
              recommendations.map((reco, i) => (
                <div key={i} style={{ marginBottom: 12 }}>
                  {reco.title && <strong style={{ fontSize: 12.5 }}>{reco.title}</strong>}
                  <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.5, margin: "4px 0" }}>{reco.clauseText}</div>
                  <p className="lj-muted" style={{ margin: "4px 0 6px" }}>
                    <strong>Avantages :</strong> {reco.benefits}
                    {reco.riskReduction && (
                      <>
                        {" · "}
                        <strong>Réduction du risque :</strong> {reco.riskReduction}
                      </>
                    )}
                  </p>
                  <button className="lj-btn small" onClick={() => handleApply(reco.clauseText)} disabled={busy}>
                    {busy ? "Application…" : "Appliquer dans le document (révision)"}
                  </button>
                </div>
              ))
            )}
          </div>
        </>
      )}

      {tab === "cases" && (
        <div className="lj-card">
          <div className="lj-section-title">⚖️ Jurisprudence</div>
          {!cases ? (
            <p className="lj-muted">Recherche des décisions de justice en cours…</p>
          ) : casesError ? (
            <>
              <div className="lj-status err">La recherche de jurisprudence n'a pas abouti. {casesError}</div>
              <button className="lj-btn secondary small" style={{ marginTop: 8 }} onClick={() => loadCases(true)}>
                Réessayer
              </button>
            </>
          ) : cases.length === 0 ? (
            <>
              <p className="lj-muted">Aucune décision trouvée pour cette clause.</p>
              <button className="lj-btn secondary small" onClick={() => loadCases(true)}>
                Relancer la recherche
              </button>
            </>
          ) : (
            <>
              <p className="lj-muted" style={{ margin: "2px 0 0" }}>
                {cases.length} décision{cases.length > 1 ? "s" : ""} en lien avec cette clause.
              </p>
              {cases.map((c, i) => {
                const when = c.date || (c.year ? String(c.year) : "");
                return (
                  <div key={c.id || i} className="lj-case">
                    <div className="lj-case-title">{c.title || c.citation || c.court || "Décision"}</div>
                    <div className="lj-case-meta">
                      {c.solution && <span className="lj-case-solution">{c.solution}</span>}
                      {/* Juridiction et date seulement si le titre ne les donne pas déjà. */}
                      {c.court && c.title.indexOf(c.court.split(" — ")[0]) === -1 && <span>{c.court}</span>}
                      {when && c.title.indexOf(when) === -1 && <span>{when}</span>}
                    </div>
                    {c.litige && (
                      <p>
                        <strong>Litige :</strong> {c.litige}
                      </p>
                    )}
                    {c.resultat && (
                      <p>
                        <strong>Résultat :</strong> {c.resultat}
                      </p>
                    )}
                    {c.summary && !c.litige && !c.resultat && <p>{c.summary}</p>}
                    {c.url && (
                      <a href={c.url} target="_blank" rel="noreferrer">
                        Consulter la décision ›
                      </a>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}

      {tab === "question" && (
        <div className="lj-card">
          <div className="lj-section-title">❓ Poser une question sur cette clause</div>
          <textarea
            className="lj-textarea"
            rows={3}
            placeholder="Ex. : cette clause est-elle opposable si le salarié refuse le renouvellement ?"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button className="lj-btn small" onClick={handleAsk} disabled={asking || !question.trim()}>
            {asking ? "Réponse en cours…" : "Poser la question"}
          </button>
          {answer && (
            <div className="lj-clause-text" style={{ marginTop: 8 }}>
              <RichText>{answer}</RichText>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const emptyAI: ClauseAI = {
  summary: "",
  riskLevel: "Medium",
  riskScore: 50,
  litigation: "",
  issues: [],
  advice: "",
  alternatives: [],
};

export default ClauseDetail;
