/**
 * Tests unitaires de la connexion Google / Microsoft (src/securite/addinAuth.ts) :
 * adresse du complément Word, adresse de retour Google, `state` OAuth, jeton.
 * Sans base de données ni réseau.
 *
 *   npm run test:addin
 */
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

// Le secret doit être posé AVANT l'import du module testé, et l'adresse du
// complément ne doit pas dépendre du poste qui lance les tests.
process.env.JWT_SECRET = "secret-de-test";
delete process.env.ADDIN_URL;
delete process.env.HOST_FRONT;
const SECRET = process.env.JWT_SECRET;

const {
  adresseDuComplement,
  cleStateOAuth,
  googleRedirectUri,
  lireStateOAuth,
  redirectAddin,
  signAddinToken,
  signerStateOAuth,
} = await import("../src/securite/addinAuth.js");

let reussis = 0;
function test(nom: string, corps: () => void) {
  corps();
  reussis += 1;
  console.log(`  ok  ${nom}`);
}

/** Un `state` fabriqué à la main, par défaut avec la bonne clé. */
const state = (payload: object, expiresIn: string | number = "15m", cle = cleStateOAuth()) =>
  jwt.sign(payload, cle, { expiresIn: expiresIn as jwt.SignOptions["expiresIn"] });

console.log("adresseDuComplement");
test("ADDIN_URL prime, sans barre finale", () => {
  assert.equal(adresseDuComplement({ ADDIN_URL: "https://exemple.fr/addin/" }), "https://exemple.fr/addin");
});
test("site en ligne : sous-dossier word-addin du site", () => {
  assert.equal(adresseDuComplement({ HOST_FRONT: "https://app.lumenjuris.com" }), "https://app.lumenjuris.com/word-addin");
  assert.equal(adresseDuComplement({ HOST_FRONT: "https://app.lumenjuris.com/" }), "https://app.lumenjuris.com/word-addin");
});
test("interface en local (http ou https) : serveur de dev du complément", () => {
  assert.equal(adresseDuComplement({ HOST_FRONT: "http://localhost:5173" }), "https://localhost:3001");
  assert.equal(adresseDuComplement({ HOST_FRONT: "https://localhost:5173" }), "https://localhost:3001");
  assert.equal(adresseDuComplement({ HOST_FRONT: "https://127.0.0.1:5173" }), "https://localhost:3001");
  assert.equal(adresseDuComplement({}), "https://localhost:3001");
});
test("un domaine qui commence par « localhost » n'est pas pris pour du local", () => {
  assert.equal(adresseDuComplement({ HOST_FRONT: "https://localhost.exemple.fr" }), "https://localhost.exemple.fr/word-addin");
});

console.log("googleRedirectUri");
const HOST = "https://app.node.lumenjuris.com";
const RETOUR = `${HOST}/auth/google/callback`;
test("sans réglage : adresse construite sur HOST", () => {
  assert.equal(googleRedirectUri({ HOST }), RETOUR);
  assert.equal(googleRedirectUri({ HOST, GOOGLE_REDIRECT_URI: "" }), RETOUR);
  assert.equal(googleRedirectUri({ HOST, GOOGLE_REDIRECT_URI: "   " }), RETOUR);
});
test("réglage qui désigne la route de retour : retenu (dev, passage par le serveur du complément)", () => {
  assert.equal(
    googleRedirectUri({ HOST, GOOGLE_REDIRECT_URI: "https://localhost:3001/auth/google/callback" }),
    "https://localhost:3001/auth/google/callback",
  );
  assert.equal(
    googleRedirectUri({ HOST: "http://localhost:3020", GOOGLE_REDIRECT_URI: "http://localhost:3020/auth/google/callback" }),
    "http://localhost:3020/auth/google/callback",
  );
});
test("réglage qui ne désigne pas la route de retour (valeur en ligne : l'adresse du site) : ignoré", () => {
  for (const reglage of [
    "https://app.lumenjuris.com",
    "https://app.lumenjuris.com/",
    "https://app.node.lumenjuris.com/auth/google/callback/",
    "https://app.node.lumenjuris.com/auth/microsoft/callback",
    "liens du callback google redirection",
    "/auth/google/callback",
  ]) {
    assert.equal(googleRedirectUri({ HOST, GOOGLE_REDIRECT_URI: reglage }), RETOUR, reglage);
  }
});

console.log("state OAuth");
test("un state signé par signerStateOAuth est relu : site", () => {
  assert.deepEqual(lireStateOAuth(signerStateOAuth("google-oauth", false, "15m"), "google-oauth"), { ok: true, addin: false });
});
test("un state signé par signerStateOAuth est relu : complément", () => {
  assert.deepEqual(lireStateOAuth(signerStateOAuth("microsoft-oauth", true, "15m"), "microsoft-oauth"), { ok: true, addin: true });
});
test("deux states ne sont jamais identiques (nonce) et expirent au bout de la durée demandée", () => {
  const a = signerStateOAuth("google-oauth", true, "15m");
  assert.notEqual(a, signerStateOAuth("google-oauth", true, "15m"));
  const payload = jwt.decode(a) as { exp: number; iat: number; nonce: string };
  assert.equal(payload.exp - payload.iat, 900);
  assert.ok(payload.nonce.length >= 32);
});
test("un state n'est PAS un jeton de session : la clé des sessions le refuse", () => {
  // Le relais vérifie les sessions avec JWT_SECRET : un state ne doit pas passer.
  assert.throws(() => jwt.verify(signerStateOAuth("google-oauth", false, "15m"), SECRET));
  assert.notEqual(cleStateOAuth(), SECRET);
});
test("un jeton de session (signé avec JWT_SECRET) n'est PAS un state", () => {
  const session = jwt.sign({ userId: 1, role: "USER", purpose: "google-oauth", addin: true }, SECRET, { expiresIn: "15m" });
  assert.deepEqual(lireStateOAuth(session, "google-oauth"), { ok: false, addin: false });
});
test("state expiré du complément : refusé, mais on sait qu'il vient du complément", () => {
  assert.deepEqual(lireStateOAuth(state({ purpose: "google-oauth", addin: true }, -10), "google-oauth"), { ok: false, addin: true });
});
test("state expiré du site : refusé, branche site", () => {
  assert.deepEqual(lireStateOAuth(state({ purpose: "google-oauth", addin: false }, -10), "google-oauth"), { ok: false, addin: false });
});
test("state d'un autre fournisseur : refusé, et jamais la branche complément", () => {
  assert.deepEqual(lireStateOAuth(signerStateOAuth("microsoft-oauth", true, "15m"), "google-oauth"), { ok: false, addin: false });
});
test("state signé avec une autre clé (forgé) : refusé, branche site", () => {
  assert.deepEqual(lireStateOAuth(state({ purpose: "google-oauth", addin: true }, "15m", "autre-cle"), "google-oauth"), { ok: false, addin: false });
});
test("state non signé (alg none) : refusé", () => {
  const forge =
    Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url") +
    "." +
    Buffer.from(JSON.stringify({ purpose: "google-oauth", addin: true, exp: 9999999999 })).toString("base64url") +
    ".";
  assert.deepEqual(lireStateOAuth(forge, "google-oauth"), { ok: false, addin: false });
});
test("state sans date d'expiration : refusé", () => {
  const sansExp = jwt.sign({ purpose: "google-oauth", addin: true }, cleStateOAuth());
  assert.deepEqual(lireStateOAuth(sansExp, "google-oauth"), { ok: false, addin: true });
});
test("state absent, vide, tableau ou illisible : refusé", () => {
  for (const valeur of [undefined, "", "abc", ["a", "b"], { a: 1 }, 42]) {
    assert.deepEqual(lireStateOAuth(valeur, "google-oauth"), { ok: false, addin: false });
  }
});

console.log("jeton et redirection");
test("le jeton du complément porte userId (nombre) et rôle, signé avec JWT_SECRET", () => {
  const payload = jwt.verify(signAddinToken(7, "USER"), SECRET) as { userId: number; role: string; exp: number; iat: number };
  assert.equal(payload.userId, 7);
  assert.equal(typeof payload.userId, "number");
  assert.equal(payload.role, "USER");
  assert.equal(payload.exp - payload.iat, 7 * 24 * 3600);
});
test("la redirection met le résultat dans le fragment, jamais dans la requête", () => {
  const cibles: string[] = [];
  const res = { redirect: (url: string) => cibles.push(url) } as never;
  redirectAddin(res, { error: "annule" });
  redirectAddin(res, { token: "a.b.c" });
  assert.deepEqual(cibles, [
    "https://localhost:3001/auth-dialog.html#error=annule",
    "https://localhost:3001/auth-dialog.html#token=a.b.c",
  ]);
  assert.ok(cibles.every((url) => !url.includes("?")));
});

console.log(`\n${reussis} tests réussis`);
