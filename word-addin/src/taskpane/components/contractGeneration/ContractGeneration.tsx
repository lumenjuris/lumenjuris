import * as React from "react";
import QuestionStep from "./QuestionStep";
import VariablesForm from "./VariablesForm";
import StatusMessage, { Status } from "../common/StatusMessage";
import { ContractDraft, WizardQuestion } from "../../core/types";
import {
  AuthError,
  QuotaExceededError,
  DraftInterruptedError,
  generateContractQuestions,
  PartialDraft,
  streamContractDraft,
} from "../../core/lumenService";
import { appendContractSections, beginContract, fillContractFields, insertContract } from "../../core/wordDocument";
import PrefillPanel from "./PrefillPanel";

/**
 * Parcours « Créer de zéro » de la plateforme (GenerateurHub → ScratchWizard),
 * adapté à Word : le contrat rédigé est inséré dans le document au lieu
 * d'ouvrir l'éditeur.
 *  title      — intitulé du contrat + RGPD ;
 *  loading    — préparation des questions ;
 *  asking     — une question par écran (passable) ;
 *  generating — rédaction (1 crédit « generatorFromScratch ») ;
 *  fill       — champs à compléter puis insertion ;
 *  done       — contrat inséré.
 */
type Step = "title" | "loading" | "asking" | "generating" | "fill" | "done";

interface Props {
  onSessionExpired: (notice: Status) => void;
}

// Suggestions : un mot sur le bouton (elles tiennent sur une ligne), l'intitulé complet dans le champ.
const EXEMPLES = [
  { court: "Prestation", titre: "Contrat de prestation de services informatiques" },
  { court: "Confidentialité", titre: "Accord de confidentialité entre deux sociétés" },
  { court: "Freelance", titre: "Contrat de mission freelance" },
];

const ContractGeneration: React.FC<Props> = ({ onSessionExpired }) => {
  const [step, setStep] = React.useState<Step>("title");
  const [title, setTitle] = React.useState("");
  const [brief, setBrief] = React.useState("");
  const [includeRgpd, setIncludeRgpd] = React.useState(true);
  const [questions, setQuestions] = React.useState<WizardQuestion[]>([]);
  const [answers, setAnswers] = React.useState<Record<string, string>>({});
  const [idx, setIdx] = React.useState(0);
  const [draft, setDraft] = React.useState<ContractDraft | null>(null);
  // Valeurs des champs du contrat inséré (saisies ou préremplies).
  const [values, setValues] = React.useState<Record<string, string>>({});
  // Valeurs déjà écrites dans le document (pour repérer celles qui changent).
  const applied = React.useRef<Record<string, string>>({});
  // Nombre d'articles déjà écrits dans le document pendant la rédaction.
  const [written, setWritten] = React.useState(0);
  // Le titre du contrat est déjà posé dans le document (les articles suivent).
  const [titled, setTitled] = React.useState(false);
  const [inserting, setInserting] = React.useState(false);
  const [status, setStatus] = React.useState<Status | null>(null);
  // Écran d'où la rédaction a été lancée : on y revient en cas d'échec.
  const origin = React.useRef<"title" | "asking">("title");
  // Invalide les réponses d'une opération abandonnée (retour arrière).
  const opId = React.useRef(0);

  const canStart = title.trim().length >= 3;

  // Questions de cadrage demandées EN AVANCE, pendant que l'utilisateur finit
  // de lire l'écran : la même demande à l'IA, simplement partie plus tôt. Au
  // clic sur « Personnaliser davantage », elles sont souvent déjà là.
  const questionsEnAvance = React.useRef<{ title: string; promise: Promise<WizardQuestion[]> } | null>(null);
  const questionsFor = (wanted: string): Promise<WizardQuestion[]> => {
    const kept = questionsEnAvance.current;
    if (kept && kept.title === wanted) return kept.promise;
    const promise = generateContractQuestions(wanted);
    questionsEnAvance.current = { title: wanted, promise };
    // Un échec n'est pas gardé : le clic refera la demande et affichera l'erreur.
    promise.catch(() => {
      if (questionsEnAvance.current && questionsEnAvance.current.promise === promise) questionsEnAvance.current = null;
    });
    return promise;
  };
  // Intitulé saisi et stable depuis une seconde : on lance la préparation.
  React.useEffect(() => {
    const wanted = title.trim();
    if (step !== "title" || wanted.length < 12) return undefined;
    const timer = setTimeout(() => void questionsFor(wanted).catch(() => {}), 1000);
    return () => clearTimeout(timer);
  }, [title, step]);

  /** Erreurs communes : session expirée, quota, IA indisponible. */
  const handleError = (error: unknown, fallback: string): void => {
    if (error instanceof AuthError) {
      onSessionExpired({ kind: "warn", text: "Votre session a expiré. Reconnectez-vous pour continuer." });
      return;
    }
    if (error instanceof QuotaExceededError) {
      setStatus({ kind: "warn", text: error.message });
      return;
    }
    setStatus({ kind: "err", text: fallback });
  };

  const startGuided = async () => {
    const id = ++opId.current;
    setStatus(null);
    setStep("loading");
    try {
      const qs = await questionsFor(title.trim());
      if (opId.current !== id) return;
      setQuestions(qs);
      setAnswers({});
      setIdx(0);
      setStep("asking");
    } catch (error) {
      if (opId.current !== id) return;
      setStep("title");
      handleError(error, "Service IA indisponible — impossible de préparer les questions.");
    }
  };

  // finalAnswers est passé explicitement : juste après la dernière réponse,
  // l'état `answers` n'est pas encore à jour.
  const generate = async (from: "title" | "asking", finalAnswers: Record<string, string> = answers) => {
    const id = ++opId.current;
    origin.current = from;
    setStatus(null);
    setWritten(0);
    setTitled(false);
    setStep("generating");

    // Le contrat s'écrit dans le document au fur et à mesure que l'IA le
    // rédige : chaque article terminé est ajouté sans attendre les suivants.
    // Les ajouts se suivent un par un (`file`), dans l'ordre.
    let begun = false;
    let inserted = 0;
    let insertError: unknown = null;
    let file: Promise<unknown> = Promise.resolve();
    const onProgress = (partial: PartialDraft) => {
      if (opId.current !== id || insertError) return;
      const fresh = partial.sections.slice(inserted);
      // Premier signal : le titre seul, posé dans le document sans attendre les articles.
      if (fresh.length === 0 && begun) return;
      inserted = partial.sections.length;
      const labels: Record<string, string> = {};
      partial.variables.forEach((v) => (labels[v.id] = v.label));
      const heading = partial.title || title.trim().toUpperCase();
      const start = !begun;
      begun = true;
      file = file
        .then(() => (start ? beginContract(heading) : undefined))
        .then(() => (fresh.length > 0 ? appendContractSections(fresh, {}, labels) : undefined))
        .then(() => {
          if (opId.current === id) {
            setWritten(inserted);
            setTitled(true);
          }
        })
        .catch((error) => {
          insertError = error;
        });
    };

    try {
      const result = await streamContractDraft(
        title.trim(),
        from === "asking"
          ? { mode: "questions", answers: questions.map((q) => ({ question: q.question, answer: finalAnswers[q.id] ?? "" })) }
          : { mode: "brief", brief: brief.trim() || title.trim() },
        includeRgpd,
        onProgress
      );
      await file;
      if (opId.current !== id) return;
      setDraft(result);
      setValues({});
      applied.current = {};
      try {
        if (insertError) throw insertError;
        if (!begun) {
          // Rédaction reçue d'un seul bloc (relais ou navigateur sans livraison progressive).
          await insertContract(result, {});
        } else {
          // Articles arrivés après le dernier passage, puis libellés définitifs des champs.
          const labels: Record<string, string> = {};
          result.variables.forEach((v) => (labels[v.id] = v.label));
          if (result.sections.length > inserted) await appendContractSections(result.sections.slice(inserted), {}, labels);
          await fillContractFields(result.variables, {});
        }
        setStatus({ kind: "ok", text: "Contrat inséré dans le document. Complétez ses champs ci-dessous : ils se mettent à jour dans le texte." });
      } catch (error) {
        setStatus({ kind: "err", text: `Insertion impossible : ${error instanceof Error ? error.message : String(error)}` });
      }
      setStep("fill");
    } catch (error) {
      if (opId.current !== id) return;
      setStep(from);
      if (error instanceof DraftInterruptedError) {
        setStatus({
          kind: "err",
          text: begun ? `${error.message} Le début du contrat est resté dans le document : supprimez-le avant de relancer.` : error.message,
        });
        return;
      }
      handleError(error, "Échec de la rédaction. Réessayez.");
    }
  };

  const answer = (value: string) => {
    const q = questions[idx];
    const next = { ...answers, [q.id]: value };
    setAnswers(next);
    if (idx < questions.length - 1) setIdx(idx + 1);
    else void generate("asking", next);
  };

  /** Écrit les valeurs saisies dans le contrat déjà inséré. */
  const applyValues = async (next: Record<string, string>) => {
    if (!draft) return;
    setInserting(true);
    // Les champs dont la valeur vient de changer sont surlignés un instant dans le document.
    const changed = Object.keys(next).filter((id) => (next[id] ?? "").trim() !== (applied.current[id] ?? "").trim());
    try {
      const { found, remaining } = await fillContractFields(draft.variables, next, changed);
      applied.current = { ...next };
      setStatus(
        found === 0
          ? { kind: "warn", text: "Le contrat n'est plus dans le document : ses champs ne peuvent pas être mis à jour." }
          : remaining > 0
            ? { kind: "ok", text: `Document mis à jour. ${remaining} emplacement${remaining > 1 ? "s" : ""} reste${remaining > 1 ? "nt" : ""} à compléter, repéré${remaining > 1 ? "s" : ""} entre crochets.` }
            : { kind: "ok", text: "Document mis à jour : tous les champs sont remplis." }
      );
    } catch (error) {
      setStatus({ kind: "err", text: `Mise à jour impossible : ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setInserting(false);
    }
  };

  /** Préremplissage : les valeurs trouvées vont dans le formulaire ET dans le document. */
  const handlePrefill = (found: Record<string, string>) => {
    const next = { ...values, ...found };
    setValues(next);
    void applyValues(next);
  };

  const restart = () => {
    opId.current += 1;
    setStep("title");
    setTitle("");
    setBrief("");
    setQuestions([]);
    setAnswers({});
    setIdx(0);
    setDraft(null);
    setValues({});
    applied.current = {};
    setStatus(null);
  };

  /** Retour arrière (abandonne l'opération en cours). */
  const back = () => {
    opId.current += 1;
    setStatus(null);
    if (step === "asking" && idx > 0) setIdx(idx - 1);
    else if (step === "generating") setStep(origin.current);
    else setStep("title");
  };

  /* ---------- Intitulé du contrat ---------- */
  if (step === "title") {
    return (
      <div className="lj-auth-card">
        <label className="lj-label" htmlFor="lj-gen-title" style={{ marginTop: 0 }}>
          Quel contrat souhaitez-vous créer ?
        </label>
        <input
          id="lj-gen-title"
          className="lj-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={`Ex : ${EXEMPLES[0].titre}`}
        />
        <div className="lj-gen-examples">
          {EXEMPLES.map((ex) => (
            <button key={ex.court} type="button" title={ex.titre} onClick={() => setTitle(ex.titre)}>
              {ex.court}
            </button>
          ))}
        </div>

        <label className="lj-label" htmlFor="lj-gen-brief">
          Précisions (facultatif)
        </label>
        <textarea
          id="lj-gen-brief"
          className="lj-textarea"
          rows={3}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          placeholder="Ex : mission de 6 mois, facturation mensuelle, clause de non-sollicitation."
        />

        <label className="lj-gen-check">
          <input type="checkbox" checked={includeRgpd} onChange={(e) => setIncludeRgpd(e.target.checked)} />
          Inclure un article RGPD
        </label>

        <button
          type="button"
          className="lj-choice"
          disabled={!canStart}
          title="Rédigé tout de suite à partir de l'intitulé et de vos précisions."
          onClick={() => void generate("title")}
        >
          <span>
            <strong>Générer maintenant</strong>
          </span>
          <span aria-hidden="true">›</span>
        </button>
        <button
          type="button"
          className="lj-choice"
          disabled={!canStart}
          title="Quelques questions simples pour un contrat sur mesure."
          onClick={() => void startGuided()}
        >
          <span>
            <strong>Répondre à quelques questions</strong>
          </span>
          <span aria-hidden="true">›</span>
        </button>
        <StatusMessage status={status} />
      </div>
    );
  }

  /* ---------- Attente IA ---------- */
  if (step === "loading" || step === "generating") {
    return (
      <div className="lj-auth-card" style={{ textAlign: "center" }}>
        <div className="lj-spinner" aria-hidden="true" />
        <p className="lj-muted" style={{ margin: "10px 0 0" }}>
          {step === "loading"
            ? "Préparation des questions…"
            : written > 0
              ? `Rédaction en cours : ${written} article${written > 1 ? "s" : ""} déjà dans le document…`
              : titled
                ? "Le titre est dans le document, les articles arrivent…"
                : "Rédaction du contrat… Les articles apparaîtront dans le document au fur et à mesure."}
        </p>
        {step === "generating" && includeRgpd && <p className="lj-muted" style={{ margin: "2px 0 0" }}>Article RGPD inclus.</p>}
        <button type="button" className="lj-logout" style={{ marginTop: 10 }} onClick={back}>
          ‹ Retour
        </button>
      </div>
    );
  }

  /* ---------- Questions ---------- */
  if (step === "asking" && questions[idx]) {
    return (
      <>
        <button type="button" className="lj-logout" onClick={back} style={{ marginBottom: 6 }}>
          ‹ Retour
        </button>
        <QuestionStep
          key={questions[idx].id}
          question={questions[idx]}
          index={idx}
          total={questions.length}
          previous={answers[questions[idx].id]}
          onAnswer={answer}
          onPrevious={idx > 0 ? () => setIdx(idx - 1) : undefined}
        />
        <StatusMessage status={status} />
      </>
    );
  }

  /* ---------- Champs à compléter ---------- */
  if (step === "fill" && draft) {
    return (
      <>
        <StatusMessage status={status} />
        <PrefillPanel variables={draft.variables} onFill={handlePrefill} disabled={inserting} />
        <VariablesForm
          draft={draft}
          inserting={inserting}
          onInsert={(next) => void applyValues(next)}
          values={values}
          onValuesChange={setValues}
          kicker="Contrat inséré"
          submitLabel="Mettre à jour le document"
          busyLabel="Mise à jour…"
        />
        <button type="button" className="lj-logout" onClick={restart}>
          Créer un autre contrat
        </button>
      </>
    );
  }

  /* ---------- Terminé ---------- */
  return (
    <div className="lj-auth-card">
      <h3>Contrat inséré</h3>
      <StatusMessage status={status} />
      <button type="button" className="lj-btn-brand" onClick={restart}>
        Créer un autre contrat
      </button>
    </div>
  );
};

export default ContractGeneration;
