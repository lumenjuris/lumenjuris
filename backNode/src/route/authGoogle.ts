import express from "express";
import type { Request, Response, Router } from "express";
import axios from "axios";
import { createCookieAuth } from "../securite/cookieAuth.js";
import { User } from "../services/classUser.js";
import { Google } from "../services/classGoogle.js";
import { prisma } from "../../prisma/singletonPrisma.js";
import { Subscription } from "../services/classSubscription.js";
import { logger } from "../logger/logger.js";
import {
  googleRedirectUri,
  lireStateOAuth,
  redirectAddin,
  signAddinToken,
  signerStateOAuth,
  trackAddinLogin,
} from "../securite/addinAuth.js";



const routerAuthGoogle: Router = express.Router();

/**
 * Le paramètre `state` OAuth n'est valable que quelques minutes. 15 et non 5 :
 * une validation en deux étapes chez Google ou la recherche d'un mot de passe
 * dépassent vite 5 minutes, et la connexion échouait alors au retour.
 */
const DUREE_STATE_OAUTH = "15m";

//Route auth vers Google
routerAuthGoogle.get("/auth/google", (req: Request, res: Response) => {
  // Connexion lancée depuis le complément Word (fenêtre de dialogue Office).
  const addin = req.query.addin === "1";

  // État anti-CSRF signé et auto-expirant, plutôt que stocké en mémoire :
  // aucune fuite (rien à purger) et le callback peut tomber sur n'importe quelle
  // instance (la Map précédente cassait dès qu'il y avait plusieurs process).
  // Le nonce aléatoire rend chaque état unique.
  const state = signerStateOAuth("google-oauth", addin, DUREE_STATE_OAUTH);

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const redirectUri = googleRedirectUri();
  const scope = "openid email profile";

  const url =
    `https://accounts.google.com/o/oauth2/v2/auth?` +
    `client_id=${clientId}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=code` +
    `&scope=${encodeURIComponent(scope)}` +
    `&state=${state}` +
    // La fenêtre de dialogue de Word garde ses propres cookies Google : sans
    // ce paramètre, elle reconnecte d'office le dernier compte utilisé et on
    // ne peut plus en changer depuis Word. (Microsoft le demande déjà.)
    // Réservé au complément : l'adresse envoyée par le site reste identique.
    (addin ? `&prompt=select_account` : "");

  res.redirect(url);
});





//Route callback de l'auth google
routerAuthGoogle.get("/auth/google/callback", async (req: Request, res: Response) => {

  const { code, state } = req.query;

  // L'état doit être un jeton que NOUS avons signé et qui n'a pas expiré.
  // La signature suffit à écarter un state forgé ; l'expiration borne sa
  // durée de vie. (Le `code` Google, lui, n'est de toute façon utilisable
  // qu'une fois.)
  const etat = lireStateOAuth(state, "google-oauth");
  const addin = etat.addin;
  if (!etat.ok) {
    // Complément Word : la fenêtre de dialogue doit revenir prévenir le volet,
    // sinon elle reste sur cette page et le volet attend indéfiniment.
    if (addin) return redirectAddin(res, { error: "state-expire" });
    return res.status(400).send("Invalid State");
  }

  // Annulation ou refus sur l'écran Google (?error=access_denied), ou retour
  // sans code : inutile d'appeler Google avec un code vide. Le site aboutit au
  // même écran qu'avant (bandeau « google-erreur ») ; le complément, lui,
  // apprend que la connexion a été annulée.
  if (req.query.error || typeof code !== "string" || !code) {
    return addin
      ? redirectAddin(res, { error: req.query.error === "access_denied" ? "annule" : "google-erreur" })
      : res.redirect(`${process.env.HOST_FRONT}/dashboard?error=google-erreur`);
  }

  try {
    //Echanger le code contre un token
    const tokenResponse = await axios.post(
      "https://oauth2.googleapis.com/token",
      new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID!,
        client_secret: process.env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: googleRedirectUri(),
        grant_type: "authorization_code",
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } },
    );

    //Recupérer les data user de google
    const userInfo = await axios.get(
      "https://www.googleapis.com/oauth2/v3/userinfo",
      {
        headers: { Authorization: `Bearer ${tokenResponse.data.access_token}` },
      },
    );


    const { sub, email, email_verified, name, picture } = userInfo.data;

    const FRONT = process.env.HOST_FRONT;

    // Complément Word : pas de cookie, le JWT repart vers la fenêtre de dialogue.
    const erreur = (url: string, code: string) =>
      addin ? redirectAddin(res, { error: code }) : res.redirect(url);
    const connecter = (idUser: number, role: string) =>
      addin
        ? (void trackAddinLogin(idUser, "google"), redirectAddin(res, { token: signAddinToken(idUser, role) }))
        : (createCookieAuth(idUser, role, res), res.redirect(`${FRONT}/dashboard`));


    const emailVerifie = email_verified === true || email_verified === "true";
    if (!email || !emailVerifie) {
      return erreur(`${FRONT}/dashboard?error=google-email-non-verifie`, "google-email-non-verifie");
    }

    // Recherche dans la BDD d'un utilisateur inscrit avec un compte Google
    const findUser = await prisma.user.findUnique({
      where: { email: email },
    });

    if (findUser) {
      if (findUser.isBanned) {
        return erreur(`${FRONT}/dashboard?error=banned`, "banned");
      }
      return connecter(findUser.idUser, findUser.role);
    }



    //New user dans la bdd
    const newUser = await new User().create({
      email,
      nom: name,
      cgu: true,
      isVerified: true,
    });

    if (!("data" in newUser)) {
      return erreur(`${FRONT}/verify-account?reason=userNotCreated`, "userNotCreated");
    }



    //New AuthProviderAccount
    const newGoogle = await new Google().create({
      providerId: sub,
      avatarUrl: picture,
      userId: newUser.data?.idUser!,
    });

    // Activation freemium
    new Subscription()
      .activateFreemium(newUser.data?.idUser!)
      .catch(console.error);


    //Créer session JWT cookie http only
    connecter(newUser.data?.idUser!, "USER");
  } catch (err) {
    // Jamais l'erreur brute : une AxiosError embarque la requête envoyée à
    // Google (`config.data`), donc GOOGLE_CLIENT_SECRET, qui finissait dans la
    // console et dans le journal app.log.json.
    const e = err as { message?: string; response?: { status?: number; data?: { error?: string; error_description?: string } } };
    const detail = {
      message: e?.message,
      status: e?.response?.status,
      error: e?.response?.data?.error,
      description: e?.response?.data?.error_description,
    };
    console.error("[google] callback :", detail);
    logger.error("Erreur lors de la connexion via google", detail)
    // Sans réponse, le navigateur resterait suspendu sur le callback.
    if (!res.headersSent) {
      if (addin) redirectAddin(res, { error: "google-erreur" });
      else res.redirect(`${process.env.HOST_FRONT}/dashboard?error=google-erreur`);
    }
  }
},
);

export default routerAuthGoogle;
