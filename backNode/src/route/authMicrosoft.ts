import express from "express";
import type { Request, Response, Router } from "express";
import { ConfidentialClientApplication } from "@azure/msal-node";
import { createCookieAuth } from "../securite/cookieAuth.js";
import { User } from "../services/classUser.js";
import { Microsoft } from "../services/classMicrosoft.js";
import { prisma } from "../../prisma/singletonPrisma.js";
import { Subscription } from "../services/classSubscription.js";
import { Mailer } from "../infrastructure/mailer/classMailer.js";
import { logger } from "../logger/logger.js";
import {
  lireStateOAuth,
  redirectAddin,
  signAddinToken,
  signerStateOAuth,
  trackAddinLogin,
} from "../securite/addinAuth.js";

/**
 * Le paramètre `state` OAuth n'est valable que quelques minutes. 15 et non 5 :
 * une validation en deux étapes ou la recherche d'un mot de passe dépassent
 * vite 5 minutes, et la connexion échouait alors au retour.
 */
const DUREE_STATE_OAUTH = "15m";

// Configuration du client Microsoft, initialisée au démarrage pour ne pas
// dupliquer la création à chaque appel.
const microsoftConfig = {
  auth: {
    clientId: process.env.MICROSOFT_CLIENT_ID!,
    authority: `https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT_ID || "common"}`,
    clientSecret: process.env.MICROSOFT_CLIENT_SECRET!,
  },
};
const microsoftClient = new ConfidentialClientApplication(microsoftConfig);

const microsoftScopes = ["openid", "profile", "email"];

// L'URI de redirection doit être identique à l'aller (getAuthCodeUrl) et au
// retour (acquireTokenByCode), et enregistrée côté Azure. On choisit selon
// l'environnement, comme le HOST de la route Google.
const microsoftRedirectUri =
  process.env.NODE_ENV === "dev"
    ? process.env.MICROSOFT_REDIRECT_URI_LOCAL!
    : process.env.MICROSOFT_REDIRECT_URI_PROD!;

export const microsoftRouter: Router = express.Router();

// Route d'appel par le front : configure l'URL d'auth Microsoft puis redirige
// vers leurs pages pour la connexion.
microsoftRouter.get("/auth/microsoft", async (req: Request, res: Response) => {
  try {
    // État anti-CSRF signé et auto-expirant, plutôt que stocké en session :
    // aucune fuite (rien à purger) et le callback peut tomber sur n'importe
    // quelle instance. Le nonce aléatoire rend chaque état unique.
    // (Même mécanisme que la route Google, le projet n'a pas de express-session.)
    const state = signerStateOAuth("microsoft-oauth", req.query.addin === "1", DUREE_STATE_OAUTH);

    const authCodeUrl = await microsoftClient.getAuthCodeUrl({
      scopes: microsoftScopes,
      redirectUri: microsoftRedirectUri,
      state,
      prompt: "select_account",
    });

    return res.redirect(authCodeUrl);
  } catch (err) {
    console.error(
      "Erreur lors de la redirection vers microsoft auth, error : \n",
      err,
    );
    // Complément Word : on revient prévenir le volet au lieu de laisser la
    // fenêtre de dialogue sur le site.
    if (req.query.addin === "1") return redirectAddin(res, { error: "microsoft_error" });
    return res.redirect(
      `${process.env.HOST_FRONT}?error=microsoft_redirect_error`,
    );
  }
});

// Route callback de l'auth Microsoft
microsoftRouter.get(
  "/auth/microsoft/callback",
  async (req: Request, res: Response) => {
    const FRONT = process.env.HOST_FRONT;
    // Complément Word : pas de cookie, le JWT repart vers la fenêtre de dialogue.
    let addin = false;
    const erreur = (url: string, code: string) =>
      addin ? redirectAddin(res, { error: code }) : res.redirect(url);
    const connecter = (idUser: number, role: string) =>
      addin
        ? (void trackAddinLogin(idUser, "microsoft"), redirectAddin(res, { token: signAddinToken(idUser, role) }))
        : (createCookieAuth(idUser, role, res), res.redirect(`${FRONT}/dashboard`));
    try {
      const { code, state, error, error_description } = req.query;

      // L'état doit être un jeton que NOUS avons signé et qui n'a pas expiré.
      // La signature suffit à écarter un state forgé ; l'expiration borne sa
      // durée de vie. (Le `code` Microsoft, lui, n'est de toute façon utilisable
      // qu'une fois.)
      // Il est lu AVANT les contrôles ci-dessous : Microsoft le renvoie aussi
      // en cas d'erreur, et c'est lui qui dit si la connexion vient du
      // complément Word. Sans cela, une annulation laissait la fenêtre de
      // dialogue sur le site et le volet Word n'était jamais prévenu.
      const etat = lireStateOAuth(state, "microsoft-oauth");
      addin = etat.addin;

      // Contrôle de tous les champs nécessaires dans la réponse avant de
      // poursuivre sur la logique métier. Côté site, les adresses de retour
      // sont les mêmes qu'avant.
      if (error) {
        console.error("Microsoft OAuth error:", { error, error_description });
        return erreur(`${FRONT}?error=microsoft_denied`, error === "access_denied" ? "annule" : "microsoft_error");
      }
      if (!code) {
        console.error("Code indisponible dans la réponse microsoft");
        return erreur(`${FRONT}?error=microsoft_no_code`, "microsoft_error");
      }
      if (!etat.ok) {
        return erreur(`${FRONT}?error=microsoft_invalid_state`, "state-expire");
      }

      // Échange du code d'autorisation contre un token.
      const token = await microsoftClient.acquireTokenByCode({
        code: code as string,
        scopes: microsoftScopes,
        redirectUri: microsoftRedirectUri,
      });

      if (!token) {
        throw new Error("Token microsoft absent lors du callback auth");
      }

      const idTokenClaims = token.idTokenClaims as
        | Record<string, string | undefined>
        | undefined;
      if (!idTokenClaims) {
        throw new Error("Id du token claims absent");
      }

      // `oid` = identifiant stable de l'utilisateur chez Microsoft (équivalent
      // du `sub` Google), qu'on stocke comme providerId.
      const microsoftId = idTokenClaims.oid;
      const email = idTokenClaims.email || idTokenClaims.preferred_username;
      const name = idTokenClaims.name || undefined;

      if (!microsoftId || !email) {
        console.error("Claims Microsoft incomplets (oid ou email manquant)");
        return erreur(`${FRONT}?error=microsoft_error`, "microsoft_error");
      }

      // Recherche dans la BDD d'un utilisateur inscrit avec cet e-mail.
      const findUser = await prisma.user.findUnique({
        where: { email: email },
      });

      if (findUser) {
        if (findUser.isBanned) {
          // /inscription n'existe plus : la connexion se fait depuis l'accueil,
          // qui lit ce paramètre et affiche le message de blocage.
          return erreur(`${FRONT}/dashboard?error=banned`, "banned");
        }
        return connecter(findUser.idUser, findUser.role);
      }

      // Enregistrer un nouvel utilisateur dans la BDD.
      const newUser = await new User().create({
        email,
        nom: name,
        cgu: true,
        isVerified: true,
      });

      if (!("data" in newUser)) {
        return erreur(`${FRONT}/verify-account?reason=userNotCreated`, "userNotCreated");
      }

      // Nouveau AuthProviderAccount Microsoft.
      await new Microsoft().create({
        providerId: microsoftId,
        userId: newUser.data?.idUser!,
      });

      // Activation freemium.
      new Subscription()
        .activateFreemium(newUser.data?.idUser!)
        .catch(console.error);



      // Créer session JWT cookie http only.
      return connecter(newUser.data?.idUser!, "USER");
    } catch (err) {
      console.error(
        "Erreur lors du callback de microsoft auth, error : \n",
        err
      );
      logger.error("Erreur lors de l'enregistrement du compte microsft", err)
      return erreur(`${FRONT}/dashboard?error=microsoft_error`, "microsoft_error");
    }
  },
);

export default microsoftRouter;
