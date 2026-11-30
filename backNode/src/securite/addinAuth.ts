import crypto from "crypto";
import jwt from "jsonwebtoken";
import type { Response } from "express";

/**
 * Connexion Google / Microsoft depuis le complément Word.
 *
 * Le complément ouvre la connexion dans une fenêtre de dialogue Office
 * (Office.context.ui.displayDialogAsync) : Google et Microsoft refusent de
 * s'afficher dans l'iframe du volet. Au retour OAuth, on ne pose PAS de cookie
 * (l'iframe Word ne le recevrait pas) : on renvoie la fenêtre vers la page
 * `auth-dialog.html` du complément, avec le JWT dans le fragment d'URL (#),
 * jamais transmis aux serveurs. Cette page le remet au volet via messageParent.
 */

/**
 * Adresse publique du complément. Sans variable ADDIN_URL, elle se déduit du
 * site : le complément est servi par le même site que l'interface, dans son
 * sous-dossier `word-addin/` (voir doc/DEPLOIEMENT-BETA.md). Le repli sur
 * https://localhost:3001 ne vaut que si l'interface elle-même tourne en local :
 * sinon, un oubli de variable en ligne enverrait le jeton de session vers une
 * page inexistante du poste de l'utilisateur.
 */
export function adresseDuComplement(env: { ADDIN_URL?: string; HOST_FRONT?: string } = process.env): string {
  if (env.ADDIN_URL) return env.ADDIN_URL.replace(/\/$/, "");
  const front = (env.HOST_FRONT || "").replace(/\/$/, "");
  const frontEnLigne = /^https:\/\//.test(front) && !/^https:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(front);
  return frontEnLigne ? `${front}/word-addin` : "https://localhost:3001";
}

export const ADDIN_URL = adresseDuComplement();

/** Même jeton que /api/addin/session côté proxy (Bearer, 7 jours). */
export function signAddinToken(idUser: number, role: string): string {
  return jwt.sign({ userId: idUser, role }, process.env.JWT_SECRET!, { expiresIn: "7d" });
}

export function redirectAddin(res: Response, result: { token?: string; error?: string }) {
  const params = new URLSearchParams(result as Record<string, string>);
  return res.redirect(`${ADDIN_URL}/auth-dialog.html#${params.toString()}`);
}

/**
 * Adresse de retour donnée à Google : la même à l'aller et à l'échange du code,
 * et celle enregistrée dans la console Google.
 * GOOGLE_REDIRECT_URI n'est retenu que s'il désigne bien notre route de retour.
 * Ce réglage existait déjà sur le serveur avec une autre valeur (l'adresse du
 * site), que l'ancien code ne lisait pas : le prendre tel quel enverrait Google
 * vers une page qui n'est pas ce callback, et plus personne ne pourrait se
 * connecter avec Google. Dans le doute, on garde l'adresse construite sur HOST.
 */
export function googleRedirectUri(env: { GOOGLE_REDIRECT_URI?: string; HOST?: string } = process.env): string {
  const reglage = (env.GOOGLE_REDIRECT_URI || "").trim();
  try {
    if (reglage && new URL(reglage).pathname === "/auth/google/callback") return reglage;
  } catch {
    /* valeur illisible : adresse par défaut */
  }
  return `${env.HOST}/auth/google/callback`;
}

/**
 * Clé de signature du `state` OAuth : dérivée de JWT_SECRET, jamais JWT_SECRET
 * lui-même. Le `state` part en clair dans l'adresse de redirection vers Google
 * ou Microsoft, que n'importe qui obtient en appelant /auth/google. Signé avec
 * la clé des sessions, il était accepté tel quel par le relais comme un jeton
 * de session (sans utilisateur) : de quoi appeler les routes d'IA sans compte.
 * Avec une clé à part, un `state` n'est plus qu'un `state`.
 */
export function cleStateOAuth(): string {
  return crypto.createHmac("sha256", process.env.JWT_SECRET!).update("oauth-state").digest("hex");
}

/** Signe le `state` OAuth envoyé à Google / Microsoft (voir cleStateOAuth). */
export function signerStateOAuth(purpose: string, addin: boolean, duree: string): string {
  return jwt.sign({ nonce: crypto.randomUUID(), purpose, addin }, cleStateOAuth(), {
    expiresIn: duree as jwt.SignOptions["expiresIn"],
  });
}

/**
 * Lit le `state` OAuth que nous avons signé à l'aller.
 *  - `ok`    : signature valide, bon usage (`purpose`) et non expiré ;
 *  - `addin` : la connexion vient du complément Word.
 * La signature est TOUJOURS vérifiée (un state forgé ne peut pas choisir la
 * branche complément) ; seule l'expiration est jugée à part. Ainsi, quand un
 * state authentique a expiré, on sait encore vers où renvoyer l'erreur :
 * sans cela, la fenêtre de dialogue du complément restait sur une page
 * d'erreur du site et le volet Word n'était jamais prévenu.
 */
export function lireStateOAuth(state: unknown, purpose: string): { ok: boolean; addin: boolean } {
  try {
    const payload = jwt.verify(typeof state === "string" ? state : "", cleStateOAuth(), {
      ignoreExpiration: true,
    }) as { purpose?: string; addin?: boolean; exp?: number };
    const bonUsage = payload.purpose === purpose;
    const expire = typeof payload.exp !== "number" || payload.exp * 1000 < Date.now();
    return { ok: bonUsage && !expire, addin: bonUsage && payload.addin === true };
  } catch {
    return { ok: false, addin: false };
  }
}

/**
 * Trace une connexion Google / Microsoft depuis le complément Word dans le
 * suivi d'usage (FeatureUsage, source "word-addin"). Best-effort.
 */
export async function trackAddinLogin(idUser: number, provider: "google" | "microsoft"): Promise<void> {
  const feature = `addin_login_${provider}`;
  try {
    const { prisma } = await import("../../prisma/singletonPrisma.js");
    try {
      await prisma.featureUsage.create({ data: { feature, userId: idUser, source: "word-addin" } });
    } catch {
      // Base pas encore migrée (colonne `source`, migration 20261123201611) :
      // on garde au moins la trace de la connexion, le nom de la fonction
      // suffit à reconnaître le complément.
      await prisma.featureUsage.create({ data: { feature, userId: idUser } });
    }
  } catch (e) {
    console.error("[addin] tracking connexion :", (e as Error)?.message);
  }
}
