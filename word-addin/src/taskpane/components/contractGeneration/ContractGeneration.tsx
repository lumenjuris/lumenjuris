import * as React from "react";
import QuestionStep from "./QuestionStep";
import VariablesForm from "./VariablesForm";
import StatusMessage, { Status } from "../common/StatusMessage";
import { ContractDraft, WizardQuestion } from "../../core/types";
import {
  AuthError,
  QuotaExceededError,
  generateContractDraft,
  generateContractDraftFromBrief,
  generateContractQuestions,
} from "../../core/lumenService";
import { fillContractFields, insertContract } from "../../core/wordDocument";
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

const EXEMPLES = [
  "Contrat de prestation de services informatiques",
  "Accord de confidentialité entre deux sociétés",
  "Contrat de mission freelance",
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
    setStep("generating");
    try {
      const result =
        from === "asking"
          ? await generateContractDraft(
              title.trim(),
              questions.map((q) => ({ question: q.question, answer: finalAnswers[q.id] ?? "" })),
              includeRgpd
            )
          : await generateContractDraftFromBrief(title.trim(), brief.trim() || title.trim(), includeRgpd);
      if (opId.current !== id) return;
      setDraft(result);
      setValues({});
      // Le contrat est inséré dans le document dès qu'il est rédigé : on le
      // lit tout de suite, et ses champs se complètent ensuite depuis le volet.
      try {
        await insertContract(result, {});
        setStatus({ kind: "ok", text: "Contrat inséré dans le document. Complétez ses champs ci-dessous : ils se mettent à jour dans le texte." });
      } catch (error) {
        setStatus({ kind: "err", text: `Insertion impossible : ${error instanceof Error ? error.message : String(error)}` });
      }
      setStep("fill");
    } catch (error) {
      if (opId.current !== id) return;
      setStep(from);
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
    try {
      const { found, remaining } = await fillContractFields(draft.variables, next);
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
        <h3>Créer un contrat</h3>
        <p className="lj-muted" style={{ margin: "0 0 10px" }}>
          Décrivez le contrat souhaité : il est rédigé par l'IA puis inséré à l'emplacement du curseur.
        </p>
        <label className="lj-label" htmlFor="lj-gen-title">Quel contrat souhaitez-vous créer ?</label>
        <input
          id="lj-gen-title"
          className="lj-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={`Ex : ${EXEMPLES[0]}`}
        />
        <div className="lj-gen-examples">
          {EXEMPLES.map((ex) => (
            <button key={ex} type="button" onClick={() => setTitle(ex)}>
              {ex}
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
          Inclure un article RGPD (protection des données personnelles)
        </label>

        <button type="button" className="lj-choice" disabled={!canStart} onClick={() => void generate("title")}>
          <span>
            <strong>Générer maintenant</strong>
            <small>Rédigé tout de suite à partir de l'intitulé et de vos précisions.</small>
          </span>
          <span aria-hidden="true">›</span>
        </button>
        <button type="button" className="lj-choice" disabled={!canStart} onClick={() => void startGuided()}>
          <span>
            <strong>Personnaliser davantage</strong>
            <small>Quelques questions simples pour un contrat sur mesure.</small>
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
          {step === "loading" ? "Préparation des questions…" : "Rédaction du contrat…"}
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
          help="Remplissez ce que vous savez : chaque champ est écrit dans le contrat, partout où il apparaît."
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
      <p className="lj-muted" style={{ margin: "8px 0 10px" }}>
        Relisez le contrat dans le document. Vous pouvez ensuite l'analyser (« Analyser un contrat ») ou en faire
        un modèle réutilisable (« Importer un modèle »).
      </p>
      <button type="button" className="lj-btn-brand" onClick={restart}>
        Créer un autre contrat
      </button>
    </div>
  );
};

export default ContractGeneration;
