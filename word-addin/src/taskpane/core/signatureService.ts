/* global fetch, document, window, atob */
import { AuthError, clearToken, getToken, PROXY_BASE, QuotaExceededError, request } from "./lumenService";

/**
 * Signature électronique — mêmes routes, mêmes données et mêmes règles que le
 * module « Signature » de la plateforme (front/…/signature, voir son README).
 * Seule différence : le PDF n'est pas déposé, c'est le document Word ouvert,
 * converti en PDF par Word lui-même.
 */

export type SignerRole = "self" | "counterparty";
export type FieldType = "signature" | "initial";

/** Zone posée sur le PDF, en pourcentage de la page (0..1). */
export interface SignField {
  id: string;
  type: FieldType;
  signer: SignerRole;
  /** Index de page (0-based). */
  page: number;
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
  /** Image PNG (data URL) une fois signé. */
  value?: string;
  /** Date de signature (ISO). */
  signedAt?: string;
}

export const SIGNER_HEX: Record<SignerRole, string> = { self: "#4f46e5", counterparty: "#10b981" };
export const SIGNER_NAME: Record<SignerRole, string> = { self: "Vous", counterparty: "Cocontractant" };

/** Taille d'une zone de signature (identique à la plateforme). */
export const DEFAULT_FIELD_SIZE = { widthPct: 0.22, heightPct: 0.06 };
/** Emplacement fixe des paraphes : coin bas-droit. */
const INITIAL_FIELD_LAYOUT = { xPct: 0.84, yPct: 0.9, widthPct: 0.12, heightPct: 0.05 };

/** Les deux zones suggérées en bas de la page indiquée (dernière page par défaut). */
export function suggestedFields(page: number): SignField[] {
  return [
    { id: "sugg_self", type: "signature", signer: "self", page, xPct: 0.08, yPct: 0.8, ...DEFAULT_FIELD_SIZE },
    { id: "sugg_counter", type: "signature", signer: "counterparty", page, xPct: 0.58, yPct: 0.8, ...DEFAULT_FIELD_SIZE },
  ];
}

/** Paraphes du cocontractant : une zone par page, sauf la dernière. */
export function buildInitialFields(numPages: number): SignField[] {
  const out: SignField[] = [];
  for (let page = 0; page < numPages - 1; page += 1) {
    out.push({ id: `initial_p${page}`, type: "initial", signer: "counterparty", page, ...INITIAL_FIELD_LAYOUT });
  }
  return out;
}

export const isValidEmail = (email: string): boolean => /\S+@\S+\.\S+/.test(email.trim());

/* ------------------------------ Enveloppes ------------------------------ */

export type EnvelopeStatus = "DRAFT" | "SENT" | "PARTIALLY_SIGNED" | "SIGNED" | "DECLINED" | "EXPIRED" | "ARCHIVED";

export interface Envelope {
  id: string;
  documentName: string;
  status: EnvelopeStatus;
  counterpartyName: string;
  counterpartyEmail: string;
  sentAt: string | null;
  createdAt: string;
}

export const STATUS_LABEL: Record<EnvelopeStatus, string> = {
  DRAFT: "Brouillon",
  SENT: "Envoyé",
  PARTIALLY_SIGNED: "Partiellement signé",
  SIGNED: "Signé",
  DECLINED: "Refusé",
  EXPIRED: "Expiré",
  ARCHIVED: "Archivé",
};

/** L'enveloppe attend encore la signature du cocontractant : elle peut être relancée. */
export const isPending = (status: EnvelopeStatus): boolean =>
  status === "SENT" || status === "PARTIALLY_SIGNED" || status === "EXPIRED";

export async function listEnvelopes(): Promise<Envelope[]> {
  const data = await request<{ data?: Envelope[] }>("GET", "/api/signature-envelope");
  return Array.isArray(data.data) ? data.data : [];
}

/** Relance l'invitation à signer (repousse l'expiration de 14 jours). */
export async function resendEnvelope(id: string): Promise<void> {
  await request("POST", "/api/signature-envelope/resend", { externalId: id });
}

/**
 * Enregistre l'enveloppe en brouillon (PDF + zones + destinataire). Rien n'est
 * envoyé au cocontractant tant que l'émetteur n'a pas confirmé par code.
 */
export async function createEnvelope(input: {
  documentName: string;
  fileBase64: string;
  numPages: number;
  fields: SignField[];
  counterpartyName: string;
  counterpartyEmail: string;
}): Promise<string> {
  const data = await request<{ success?: boolean; message?: string; data?: { id: string } }>(
    "POST",
    "/api/signature-envelope",
    {
      documentName: input.documentName,
      fileBase64: input.fileBase64,
      numPages: input.numPages,
      fields: { fields: input.fields },
      counterpartyName: input.counterpartyName.trim(),
      counterpartyEmail: input.counterpartyEmail.trim(),
    }
  );
  if (!data.success || !data.data) throw new Error(data.message || "Échec de l'enregistrement du document");
  return data.data.id;
}

/** Réponse des routes de code (envoi du code / validation de la signature). */
export interface OtpResult {
  success: boolean;
  message?: string;
  /** Code d'erreur métier, ex. « OTP_WRONG_CODE », « TOO_SOON ». */
  code?: string;
  attemptsLeft?: number;
  retryAfterSeconds?: number;
  invitationSent?: boolean;
}

/** Appel du parcours de code : les erreurs métier (4xx + `code`) sont renvoyées, pas levées. */
async function postSigning(path: string, body: unknown = {}): Promise<OtpResult> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "x-lumen-client": "word-addin" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${PROXY_BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (res.status === 401) {
    clearToken();
    throw new AuthError("Session expirée — reconnectez-vous.");
  }
  const json = (await res.json().catch(() => ({}))) as OtpResult;
  if (res.status === 402) throw new QuotaExceededError(json.message || "Quota de signatures épuisé.");
  return { ...json, success: res.ok && Boolean(json.success) };
}

/** Envoie à l'émetteur le code qui confirmera sa signature. */
export const requestSenderCode = (id: string): Promise<OtpResult> =>
  postSigning(`/api/signature-envelope/${encodeURIComponent(id)}/otp`);

/** Valide la signature de l'émetteur : le serveur envoie alors l'invitation au cocontractant. */
export const confirmSenderSignature = (id: string, code: string): Promise<OtpResult> =>
  postSigning(`/api/signature-envelope/${encodeURIComponent(id)}/sign`, { code, consentAccepted: true });

/** Adresse du compte connecté : c'est elle qui reçoit le code et porte la procédure. */
export async function fetchSenderEmail(): Promise<string> {
  try {
    const data = await request<{ data?: { email?: string; profile?: { email?: string } } }>("GET", "/api/user/get");
    return data.data?.email || data.data?.profile?.email || "";
  } catch (error) {
    if (error instanceof AuthError) throw error;
    return "";
  }
}

/* ------------------------------ Lecture du PDF ------------------------------ */

interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> };
}
export interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}
interface PdfJs {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(source: { data: Uint8Array }): { promise: Promise<PdfDocument> };
}

let pdfJsLoading: Promise<PdfJs> | null = null;

/**
 * Charge le lecteur de PDF (le même que la plateforme) seulement quand la
 * signature est ouverte : il pèse lourd et ne sert à rien d'autre.
 */
function loadPdfJs(): Promise<PdfJs> {
  if (!pdfJsLoading) {
    pdfJsLoading = new Promise<PdfJs>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "pdf.min.js";
      script.onload = () => {
        const lib = (window as unknown as { pdfjsLib?: PdfJs }).pdfjsLib;
        if (!lib) {
          reject(new Error("Lecteur de PDF indisponible."));
          return;
        }
        lib.GlobalWorkerOptions.workerSrc = "pdf.worker.min.js";
        resolve(lib);
      };
      script.onerror = () => {
        pdfJsLoading = null;
        reject(new Error("Le lecteur de PDF n'a pas pu être chargé."));
      };
      document.head.appendChild(script);
    });
  }
  return pdfJsLoading;
}

/** Ouvre un PDF reçu en base64. */
export async function openPdf(base64: string): Promise<PdfDocument> {
  const lib = await loadPdfJs();
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return lib.getDocument({ data: bytes }).promise;
}

/** Dessine une page (1-based) sur le canevas, à la largeur demandée (en pixels CSS). */
export async function renderPdfPage(
  pdf: PdfDocument,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  cssWidth: number
): Promise<{ width: number; height: number }> {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: (cssWidth / base.width) * ratio });
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const height = Math.round((cssWidth * base.height) / base.width);
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${height}px`;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Affichage du document impossible.");
  await page.render({ canvasContext: context, viewport }).promise;
  return { width: cssWidth, height };
}
