import * as React from "react";
import StatusMessage, { Status } from "../common/StatusMessage";
import SignaturePad from "./SignaturePad";
import { AuthError, QuotaExceededError } from "../../core/lumenService";
import { getDocumentAsPdfBase64, getDocumentFilename } from "../../core/wordDocument";
import {
  buildInitialFields,
  confirmSenderSignature,
  createEnvelope,
  Envelope,
  fetchSenderEmail,
  isPending,
  isValidEmail,
  listEnvelopes,
  openPdf,
  PdfDocument,
  renderPdfPage,
  requestSenderCode,
  resendEnvelope,
  SIGNER_HEX,
  SIGNER_NAME,
  SignField,
  STATUS_LABEL,
  suggestedFields,
} from "../../core/signatureService";

interface Props {
  onSessionExpired: (notice: Status) => void;
}

/**
 * Signature électronique de la plateforme, adaptée à Word.
 *  list    — contrats déjà envoyés (statut, relance) + « Faire signer ce document » ;
 *  loading — Word convertit le document ouvert en PDF ;
 *  place   — étape 1 : les deux zones, pré-placées en bas de la dernière page, se glissent ;
 *  sign    — étape 2 : l'émetteur signe (dessin ou saisie) ;
 *  send    — étape 3 : destinataire, puis envoi ;
 *  otp     — confirmation par le code reçu par e-mail + consentement ;
 *  sent    — invitation partie.
 */
type Step = "list" | "loading" | "place" | "sign" | "send" | "otp" | "sent";

/** Délai avant de pouvoir redemander un code (identique au serveur). */
const RESEND_DELAY_SECONDS = 60;
const CODE_UNUSABLE_ERRORS = ["OTP_EXPIRED", "OTP_TOO_MANY_ATTEMPTS", "OTP_NO_CODE"];

const formatDate = (iso: string | null): string => {
  if (!iso) return "";
  const date = new Date(iso);
  return isNaN(date.getTime()) ? "" : date.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const SignaturePanel: React.FC<Props> = ({ onSessionExpired }) => {
  const [step, setStep] = React.useState<Step>("list");
  const [status, setStatus] = React.useState<Status | null>(null);

  // Suivi
  const [envelopes, setEnvelopes] = React.useState<Envelope[] | null>(null);
  const [resending, setResending] = React.useState<string | null>(null);

  // Document
  const [fileBase64, setFileBase64] = React.useState("");
  const [pdf, setPdf] = React.useState<PdfDocument | null>(null);
  const [page, setPage] = React.useState(0); // page affichée (0-based)
  const [fields, setFields] = React.useState<SignField[]>([]);
  const [withInitials, setWithInitials] = React.useState(false);
  const [pageSize, setPageSize] = React.useState<{ width: number; height: number } | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{ id: string; dx: number; dy: number } | null>(null);

  // Envoi
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [senderEmail, setSenderEmail] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [draftId, setDraftId] = React.useState<string | null>(null);

  // Code
  const [code, setCode] = React.useState("");
  const [consent, setConsent] = React.useState(false);
  const [codeSent, setCodeSent] = React.useState(false);
  const [codeBusy, setCodeBusy] = React.useState(false);
  const [wait, setWait] = React.useState(0);
  const [invitationSent, setInvitationSent] = React.useState(true);
  // Confirmation d'un brouillon repris depuis la liste (pas de document en cours).
  const [resumed, setResumed] = React.useState(false);

  const numPages = pdf ? pdf.numPages : 0;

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

  const loadEnvelopes = React.useCallback(() => {
    listEnvelopes()
      .then(setEnvelopes)
      .catch((error) => {
        setEnvelopes([]);
        handleError(error, "Impossible de charger vos contrats envoyés.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => loadEnvelopes(), [loadEnvelopes]);

  // Compte à rebours avant de pouvoir redemander un code.
  React.useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  // Dessin de la page affichée (étapes où l'aperçu est visible).
  // `step` fait partie des dépendances : l'aperçu est recréé à chaque étape qui l'affiche.
  React.useEffect(() => {
    const showsPage = step === "place" || step === "send";
    if (!pdf || !showsPage || !canvasRef.current || !frameRef.current) return undefined;
    let alive = true;
    const width = Math.max(200, Math.floor(frameRef.current.clientWidth));
    renderPdfPage(pdf, page + 1, canvasRef.current, width)
      .then((size) => alive && setPageSize(size))
      .catch(() => alive && setStatus({ kind: "err", text: "La page n'a pas pu être affichée." }));
    return () => {
      alive = false;
    };
  }, [pdf, page, step]);

  /* ------------------------------ Démarrage ------------------------------ */

  const start = async () => {
    setStatus(null);
    setStep("loading");
    try {
      const base64 = await getDocumentAsPdfBase64();
      const doc = await openPdf(base64);
      const last = Math.max(0, doc.numPages - 1);
      setFileBase64(base64);
      setPdf(doc);
      setPage(last);
      // Comme sur la plateforme : les deux zones sont suggérées en bas de la
      // dernière page, là où l'on signe habituellement.
      setFields(suggestedFields(last));
      setWithInitials(false);
      setDraftId(null);
      setResumed(false);
      setStep("place");
      fetchSenderEmail()
        .then(setSenderEmail)
        .catch(() => undefined);
    } catch (error) {
      setStep("list");
      handleError(error, "Le document n'a pas pu être préparé pour la signature.");
    }
  };

  const reset = () => {
    setStep("list");
    setStatus(null);
    setPdf(null);
    setFileBase64("");
    setFields([]);
    setPageSize(null);
    setName("");
    setEmail("");
    setDraftId(null);
    setCode("");
    setConsent(false);
    setResumed(false);
    loadEnvelopes();
  };

  /* ------------------------------ Zones ------------------------------ */

  const signatureFields = fields.filter((f) => f.type === "signature");
  const zonesPage = signatureFields.length > 0 ? signatureFields[0].page : page;

  const toggleInitials = (enabled: boolean) => {
    setWithInitials(enabled);
    setFields((prev) => {
      const without = prev.filter((f) => f.type !== "initial");
      return enabled ? without.concat(buildInitialFields(numPages)) : without;
    });
  };

  /** Amène les deux zones de signature sur la page affichée. */
  const moveZonesHere = () => {
    setFields((prev) => prev.map((f) => (f.type === "signature" ? { ...f, page } : f)));
    setDraftId(null);
  };

  const dragStart = (e: React.PointerEvent<HTMLDivElement>, field: SignField) => {
    if (step !== "place" || !pageSize) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    drag.current = { id: field.id, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
  };

  const dragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || !pageSize || !frameRef.current) return;
    const frame = frameRef.current.getBoundingClientRect();
    setFields((prev) =>
      prev.map((f) =>
        f.id === current.id
          ? {
              ...f,
              xPct: clamp((e.clientX - frame.left - current.dx) / pageSize.width, 0, 1 - f.widthPct),
              yPct: clamp((e.clientY - frame.top - current.dy) / pageSize.height, 0, 1 - f.heightPct),
            }
          : f
      )
    );
  };

  const dragEnd = () => {
    if (drag.current) setDraftId(null);
    drag.current = null;
  };

  /* ------------------------------ Signature ------------------------------ */

  const applySignature = (dataUrl: string) => {
    const signedAt = new Date().toISOString();
    setFields((prev) => prev.map((f) => (f.signer === "self" && f.type === "signature" ? { ...f, value: dataUrl, signedAt } : f)));
    setDraftId(null);
    setStep("send");
  };

  /* ------------------------------ Envoi ------------------------------ */

  const canSend = Boolean(name.trim()) && isValidEmail(email) && !sending;

  const askCode = async (id: string) => {
    setCodeBusy(true);
    try {
      const result = await requestSenderCode(id);
      if (result.success) {
        setCodeSent(true);
        setWait(RESEND_DELAY_SECONDS);
        setCode("");
        setStatus(null);
      } else {
        setStatus({ kind: "err", text: result.message || "Impossible d'envoyer le code." });
        if (result.retryAfterSeconds) setWait(result.retryAfterSeconds);
        // Un code envoyé il y a moins d'une minute est toujours valable.
        if (result.code === "TOO_SOON") setCodeSent(true);
      }
    } catch (error) {
      handleError(error, "Le code n'a pas pu être envoyé.");
    } finally {
      setCodeBusy(false);
    }
  };

  const send = async () => {
    if (!canSend) return;
    setStatus(null);
    setSending(true);
    try {
      let id = draftId;
      if (!id) {
        const documentName = getDocumentFilename().replace(/\.[^/.]+$/, "") + ".pdf";
        id = await createEnvelope({
          documentName,
          fileBase64,
          numPages,
          fields,
          counterpartyName: name,
          counterpartyEmail: email,
        });
        setDraftId(id);
      }
      setCode("");
      setConsent(false);
      setCodeSent(false);
      setStep("otp");
      void askCode(id);
    } catch (error) {
      handleError(error, "Le document n'a pas pu être enregistré.");
    } finally {
      setSending(false);
    }
  };

  const confirm = async () => {
    if (!draftId) return;
    setCodeBusy(true);
    setStatus(null);
    try {
      const result = await confirmSenderSignature(draftId, code);
      if (result.success) {
        setInvitationSent(result.invitationSent !== false);
        setDraftId(null);
        setStep("sent");
        return;
      }
      setStatus({
        kind: "err",
        text:
          result.code === "OTP_WRONG_CODE" && result.attemptsLeft !== undefined
            ? `Code incorrect. Il vous reste ${result.attemptsLeft} essai${result.attemptsLeft > 1 ? "s" : ""}.`
            : result.message || "La signature n'a pas pu être validée.",
      });
      if (result.code && CODE_UNUSABLE_ERRORS.indexOf(result.code) !== -1) setCode("");
    } catch (error) {
      handleError(error, "La signature n'a pas pu être validée. Réessayez.");
    } finally {
      setCodeBusy(false);
    }
  };

  /** Brouillon : l'émetteur n'avait pas encore confirmé sa signature par code. */
  const resumeDraft = (envelope: Envelope) => {
    setStatus(null);
    setName(envelope.counterpartyName);
    setEmail(envelope.counterpartyEmail);
    setDraftId(envelope.id);
    setResumed(true);
    setCode("");
    setConsent(false);
    setCodeSent(false);
    setStep("otp");
    fetchSenderEmail()
      .then(setSenderEmail)
      .catch(() => undefined);
    void askCode(envelope.id);
  };

  const resend = async (envelope: Envelope) => {
    setStatus(null);
    setResending(envelope.id);
    try {
      await resendEnvelope(envelope.id);
      setStatus({ kind: "ok", text: `Relance envoyée à ${envelope.counterpartyName}.` });
      loadEnvelopes();
    } catch (error) {
      handleError(error, "La relance n'a pas pu être envoyée.");
    } finally {
      setResending(null);
    }
  };

  /* ------------------------------ Rendu ------------------------------ */

  /** Aperçu de la page avec ses zones (déplaçables à l'étape de placement). */
  const preview = (
    <>
      {numPages > 1 && (
        <div className="lj-sign-pages">
          <button type="button" className="lj-logout" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Page précédente">
            ‹
          </button>
          <span className="lj-muted">
            Page {page + 1} / {numPages}
          </span>
          <button
            type="button"
            className="lj-logout"
            disabled={page >= numPages - 1}
            onClick={() => setPage(page + 1)}
            aria-label="Page suivante"
          >
            ›
          </button>
        </div>
      )}
      <div ref={frameRef} className="lj-sign-frame">
        <canvas ref={canvasRef} />
        {pageSize &&
          fields
            .filter((f) => f.page === page)
            .map((f) => {
              const movable = step === "place" && f.type === "signature";
              return (
                <div
                  key={f.id}
                  className={`lj-sign-zone ${movable ? "movable" : ""}`}
                  style={{
                    left: f.xPct * pageSize.width,
                    top: f.yPct * pageSize.height,
                    width: f.widthPct * pageSize.width,
                    height: f.heightPct * pageSize.height,
                    borderColor: SIGNER_HEX[f.signer],
                    background: f.value ? "rgba(255,255,255,0.85)" : `${SIGNER_HEX[f.signer]}22`,
                    color: SIGNER_HEX[f.signer],
                  }}
                  onPointerDown={movable ? (e) => dragStart(e, f) : undefined}
                  onPointerMove={movable ? dragMove : undefined}
                  onPointerUp={movable ? dragEnd : undefined}
                  onPointerCancel={movable ? dragEnd : undefined}
                >
                  {f.value ? <img src={f.value} alt="Votre signature" /> : f.type === "initial" ? "Paraphe" : SIGNER_NAME[f.signer]}
                </div>
              );
            })}
      </div>
    </>
  );

  const stepBar = (n: number, title: string) => (
    <>
      <p className="lj-gen-kicker">Étape {n} sur 3</p>
      <h3>{title}</h3>
    </>
  );

  if (step === "loading") {
    return (
      <div className="lj-auth-card" style={{ textAlign: "center" }}>
        <div className="lj-spinner" aria-hidden="true" />
        <p className="lj-muted" style={{ margin: "10px 0 0" }}>
          Préparation du document…
        </p>
      </div>
    );
  }

  if (step === "place") {
    return (
      <div className="lj-auth-card">
        {stepBar(1, "Placez les signatures")}
        {preview}
        {page !== zonesPage && (
          <button type="button" className="lj-btn secondary small" style={{ marginTop: 8 }} onClick={moveZonesHere}>
            Signer sur cette page
          </button>
        )}
        {numPages > 1 && (
          <label className="lj-gen-check" style={{ margin: "10px 0 0" }}>
            <input type="checkbox" checked={withInitials} onChange={(e) => toggleInitials(e.target.checked)} />
            Faire parapher toutes les pages
          </label>
        )}
        <StatusMessage status={status} />
        <div className="lj-gen-nav">
          <button type="button" className="lj-logout" onClick={reset}>
            ‹ Annuler
          </button>
          <button
            type="button"
            className="lj-btn small"
            onClick={() => {
              setPage(zonesPage);
              setStatus(null);
              setStep("sign");
            }}
          >
            Signer
          </button>
        </div>
      </div>
    );
  }

  if (step === "sign") {
    return (
      <div className="lj-auth-card">
        {stepBar(2, "Votre signature")}
        <SignaturePad hex={SIGNER_HEX.self} onConfirm={applySignature} onCancel={() => setStep("place")} />
      </div>
    );
  }

  if (step === "send") {
    return (
      <div className="lj-auth-card">
        {stepBar(3, "À qui envoyer le contrat ?")}
        <label className="lj-label" htmlFor="lj-sign-name">
          Nom du cocontractant
        </label>
        <input id="lj-sign-name" className="lj-input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <label className="lj-label" htmlFor="lj-sign-email">
          Son e-mail
        </label>
        <input
          id="lj-sign-email"
          className="lj-input"
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setDraftId(null);
          }}
          autoComplete="off"
        />
        {senderEmail && <p className="lj-muted">Vous recevrez une copie à {senderEmail}.</p>}
        {preview}
        <StatusMessage status={status} />
        <div className="lj-gen-nav">
          <button type="button" className="lj-logout" onClick={() => setStep("sign")}>
            ‹ Refaire ma signature
          </button>
          <button type="button" className="lj-btn small" disabled={!canSend} onClick={() => void send()}>
            {sending ? "Enregistrement…" : "Faire signer et envoyer"}
          </button>
        </div>
      </div>
    );
  }

  if (step === "otp") {
    const canConfirm = consent && /^\d{6}$/.test(code) && !codeBusy;
    return (
      <div className="lj-auth-card">
        <h3>Confirmez votre signature</h3>
        <label className="lj-label" htmlFor="lj-sign-code">
          Code de vérification
        </label>
        <p className="lj-muted" style={{ margin: "0 0 6px" }}>
          {!codeSent
            ? codeBusy
              ? "Envoi du code en cours…"
              : "Aucun code n'a encore été envoyé."
            : `Un code à 6 chiffres a été envoyé${senderEmail ? ` à ${senderEmail}` : " à l'adresse de votre compte"}. Il est valable 10 minutes.`}
        </p>
        <input
          id="lj-sign-code"
          className="lj-input lj-sign-code"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
        />
        <button type="button" className="lj-logout" disabled={codeBusy || wait > 0 || !draftId} onClick={() => draftId && void askCode(draftId)}>
          {wait > 0 ? `Renvoyer un code dans ${wait} s` : "Je n'ai rien reçu : renvoyer un code"}
        </button>
        <label className="lj-sign-consent">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>
            J'ai lu le document et j'accepte de le signer électroniquement. Je reconnais que cette signature a la même valeur
            qu'une signature manuscrite et que mon identité, mon adresse IP et la date sont enregistrées dans le journal de
            preuve.
          </span>
        </label>
        <StatusMessage status={status} />
        <div className="lj-gen-nav">
          <button type="button" className="lj-logout" disabled={codeBusy} onClick={() => (resumed ? reset() : setStep("send"))}>
            ‹ Retour
          </button>
          <button type="button" className="lj-btn small" disabled={!canConfirm} onClick={() => void confirm()}>
            Signer
          </button>
        </div>
      </div>
    );
  }

  if (step === "sent") {
    return (
      <div className="lj-auth-card">
        <h3>{invitationSent ? "Contrat envoyé pour signature" : "Signature enregistrée"}</h3>
        <div className={`lj-status ${invitationSent ? "ok" : "warn"}`}>
          {invitationSent
            ? `${name.trim()} (${email.trim()}) a reçu l'invitation à signer.`
            : "Votre signature est enregistrée, mais l'e-mail d'invitation n'est pas parti : relancez-le depuis la liste."}
        </div>
        <button type="button" className="lj-btn-brand" onClick={reset}>
          Voir mes contrats envoyés
        </button>
      </div>
    );
  }

  /* ---------- Liste ---------- */
  return (
    <>
      <div className="lj-auth-card">
        <button type="button" className="lj-btn-brand" style={{ marginTop: 0 }} onClick={() => void start()}>
          Faire signer ce document
        </button>
        <StatusMessage status={status} />
      </div>
      <div className="lj-auth-card">
        <h3>Contrats envoyés</h3>
        {!envelopes ? (
          <p className="lj-muted">Chargement…</p>
        ) : envelopes.length === 0 ? (
          <p className="lj-muted">Aucun contrat envoyé pour l'instant.</p>
        ) : (
          envelopes.map((envelope) => (
            <div key={envelope.id} className="lj-tpl-item">
              <div className="lj-prefill-head" style={{ marginBottom: 0 }}>
                <strong>{envelope.documentName}</strong>
                <span className={`lj-sign-status ${envelope.status.toLowerCase()}`}>{STATUS_LABEL[envelope.status]}</span>
              </div>
              <small>
                {[envelope.counterpartyName, formatDate(envelope.sentAt || envelope.createdAt)].filter(Boolean).join(" · ")}
              </small>
              {envelope.status === "DRAFT" && (
                <div className="lj-tpl-actions">
                  <button type="button" className="lj-btn secondary small" onClick={() => resumeDraft(envelope)}>
                    Confirmer ma signature
                  </button>
                </div>
              )}
              {isPending(envelope.status) && (
                <div className="lj-tpl-actions">
                  <button
                    type="button"
                    className="lj-btn secondary small"
                    disabled={resending !== null}
                    onClick={() => void resend(envelope)}
                  >
                    {resending === envelope.id ? "Relance…" : "Relancer"}
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </>
  );
};

export default SignaturePanel;
