import { request } from "./lumenService";
import formeJuridiqueMap from "./formeJuridique.json";

/* global fetch */

/**
 * Préremplissage d'un contrat — repris du site (front/src/components/common/
 * prefill.ts et front/src/utils/companyLookup.ts), même logique :
 *  - on reconnaît dans les champs du contrat ceux qui décrivent une société
 *    (dénomination, SIREN, adresse…) et on les regroupe par partie ;
 *  - la société de l'utilisateur vient de sa fiche Lumen Juris ;
 *  - une autre société se cherche dans le registre officiel (SIRENE, API
 *    publique « Recherche d'entreprises »), par nom, SIREN ou SIRET.
 * Rien n'est inventé : ce qu'aucune source ne donne reste à compléter.
 */

const formeJuridique = formeJuridiqueMap as Record<string, string>;

export type Donnee =
  | "denomination" | "forme_juridique" | "capital" | "siren" | "siret"
  | "adresse" | "code_postal" | "ville" | "rcs" | "representant" | "qualite"
  | "email" | "telephone" | "tva";

/** Mots désignant chaque donnée. L'ordre compte : le plus précis d'abord. */
const CORRESPONDANCES: { mots: string[]; donnee: Donnee }[] = [
  { mots: ["rcs_ville", "ville_rcs", "ville_d_immatriculation", "rcs", "greffe"], donnee: "rcs" },
  { mots: ["code_postal", "cp"], donnee: "code_postal" },
  { mots: ["tva_intracommunautaire", "tva_intracom", "numero_tva", "num_tva", "n_tva"], donnee: "tva" },
  { mots: ["representant_legal", "representant", "representee_par", "represente_par", "signataire", "dirigeant"], donnee: "representant" },
  { mots: ["denomination_sociale", "denomination", "raison_sociale", "nom_societe", "nom_entreprise", "societe", "entreprise", "nom"], donnee: "denomination" },
  { mots: ["forme_juridique", "forme"], donnee: "forme_juridique" },
  { mots: ["capital_social", "capital"], donnee: "capital" },
  { mots: ["siren"], donnee: "siren" },
  { mots: ["siret"], donnee: "siret" },
  { mots: ["ville", "commune"], donnee: "ville" },
  { mots: ["adresse", "siege_social", "siege"], donnee: "adresse" },
  { mots: ["qualite", "fonction"], donnee: "qualite" },
  { mots: ["email", "e_mail", "courriel", "mail"], donnee: "email" },
  { mots: ["telephone", "tel", "phone"], donnee: "telephone" },
];

/** Mots de liaison retirés pour isoler le nom de la partie. */
const LIAISONS = ["du", "de", "des", "la", "le", "l", "d", "legal", "social", "sociale", "siege", "numero", "n", "no", "nom", "prenom"];

export interface ChampPartie { id: string; donnee: Donnee }
export interface GroupePartie { prefixe: string; libelle: string; champs: ChampPartie[] }
export type Valeurs = Partial<Record<Donnee, string>>;

function jetons(texte: string): string[] {
  return texte
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function reconnaitreJetons(t: string[]): { prefixe: string; donnee: Donnee } | null {
  for (const { mots, donnee } of CORRESPONDANCES) {
    for (const mot of mots) {
      const m = mot.split("_");
      for (let i = 0; i + m.length <= t.length; i += 1) {
        if (m.every((x, k) => t[i + k] === x)) {
          const reste = t.slice(0, i).concat(t.slice(i + m.length)).filter((x) => LIAISONS.indexOf(x) === -1);
          return { prefixe: reste.join("_"), donnee };
        }
      }
    }
  }
  return null;
}

/** Donnée portée par un champ et partie à laquelle il appartient (nom technique, sinon libellé). */
export function reconnaitre(id: string, label?: string): { prefixe: string; donnee: Donnee } | null {
  return reconnaitreJetons(jetons(id)) ?? (label ? reconnaitreJetons(jetons(label)) : null);
}

function libelle(prefixe: string): string {
  const connus: Record<string, string> = {
    "": "La partie",
    emp: "L'employeur",
    employeur: "L'employeur",
    sal: "Le salarié",
    salarie: "Le salarié",
    partie_1: "La première partie",
    partie1: "La première partie",
    partie_2: "La seconde partie",
    partie2: "La seconde partie",
  };
  if (connus[prefixe] !== undefined) return connus[prefixe];
  const lisible = prefixe.replace(/_/g, " ").trim();
  return lisible.charAt(0).toUpperCase() + lisible.slice(1);
}

/**
 * Parties du contrat : groupes de champs portant une identité d'entreprise
 * (dénomination ou numéro d'immatriculation) et au moins deux données.
 */
export function trouverParties(variables: { id: string; label?: string }[]): GroupePartie[] {
  const groupes: GroupePartie[] = [];
  variables.forEach((v) => {
    const r = reconnaitre(v.id, v.label);
    if (!r) return;
    let g = groupes.filter((x) => x.prefixe === r.prefixe)[0];
    if (!g) {
      g = { prefixe: r.prefixe, libelle: libelle(r.prefixe), champs: [] };
      groupes.push(g);
    }
    g.champs.push({ id: v.id, donnee: r.donnee });
  });
  return groupes.filter((g) => {
    const a = (d: Donnee) => g.champs.some((c) => c.donnee === d);
    return (a("denomination") || a("siren") || a("siret")) && g.champs.length >= 2;
  });
}

function nettoyer(v: Valeurs): Valeurs {
  const out: Valeurs = {};
  (Object.keys(v) as Donnee[]).forEach((k) => {
    const val = v[k];
    if (val && val.trim()) out[k] = val.trim();
  });
  return out;
}

/** Numéro de TVA intracommunautaire français, déduit du SIREN. */
export function tvaIntracom(siren?: string | null): string | null {
  const s = (siren ?? "").replace(/\s/g, "");
  if (!/^[0-9]{9}$/.test(s)) return null;
  const cle = (12 + 3 * (Number(s) % 97)) % 97;
  return `FR${cle < 10 ? "0" : ""}${cle}${s}`;
}

/** Adresse sans code postal ni ville, quand le contrat a des champs séparés pour eux. */
function voieSeule(adresse: string, codePostal?: string | null): string {
  if (!codePostal) return adresse;
  const i = adresse.indexOf(codePostal);
  return i > 0 ? adresse.slice(0, i).replace(/[,\s]+$/, "") : adresse;
}

/** Valeur à écrire dans un champ du groupe, compte tenu des champs voisins. */
export function valeurPourChamp(groupe: GroupePartie, champ: ChampPartie, valeurs: Valeurs): string | undefined {
  const val = valeurs[champ.donnee];
  if (!val) return undefined;
  if (champ.donnee === "adresse") {
    const separes = groupe.champs.some((c) => c.donnee === "code_postal" || c.donnee === "ville");
    return separes ? voieSeule(val, valeurs.code_postal) : val;
  }
  return val;
}

/* ------------------------- Société de l'utilisateur (sa fiche) ------------------------- */

interface FicheUtilisateur {
  enterprise?: {
    name?: string | null;
    siren?: string | null;
    statusJuridique?: string | null;
    address?: { address?: string | null; codePostal?: string | null } | null;
  } | null;
  profile?: { email?: string; nom?: string; prenom?: string };
}

let ficheEnMemoire: Promise<FicheUtilisateur | null> | null = null;

/** Ce que Lumen Juris sait de l'utilisateur et de sa société (une seule lecture par session). */
export function valeursDuProfil(): Promise<Valeurs | null> {
  if (!ficheEnMemoire) {
    ficheEnMemoire = request<{ success?: boolean; data?: FicheUtilisateur }>("GET", "/api/user/get").then(
      (r) => (r && r.success && r.data ? r.data : null)
    );
    ficheEnMemoire.catch(() => {
      ficheEnMemoire = null;
    });
  }
  return ficheEnMemoire.then((fiche) => {
    const e = fiche?.enterprise;
    if (!e || (!e.name && !e.siren)) return null;
    const p = fiche?.profile;
    const representant = [p?.prenom, p?.nom].filter((x) => x && x.trim()).join(" ").trim();
    return nettoyer({
      denomination: e.name ?? undefined,
      forme_juridique: e.statusJuridique ?? undefined,
      siren: e.siren ?? undefined,
      adresse: e.address?.address ?? undefined,
      code_postal: e.address?.codePostal ?? undefined,
      tva: tvaIntracom(e.siren) ?? undefined,
      representant: representant || undefined,
      email: p?.email ?? undefined,
    });
  });
}

/* ------------------------- Autre société : registre SIRENE ------------------------- */

interface Etablissement {
  siret?: string | null;
  adresse?: string | null;
  numero_voie?: string | null;
  type_voie?: string | null;
  libelle_voie?: string | null;
  code_postal?: string | null;
  libelle_commune?: string | null;
  etat_administratif?: string | null;
}

export interface Societe {
  siren?: string | null;
  nom_complet?: string | null;
  nom_raison_sociale?: string | null;
  nature_juridique?: string | null;
  etat_administratif?: string | null;
  siege?: Etablissement | null;
  matching_etablissements?: Etablissement[] | null;
  dirigeants?: { nom?: string | null; prenoms?: string | null; qualite?: string | null; type_dirigeant?: string | null }[] | null;
}

const chiffresDe = (texte: string): string => (texte ?? "").replace(/\D/g, "");

export interface SocieteTrouvee {
  societe: Societe;
  siret?: string;
}

/**
 * Sociétés correspondant à un nom, un SIREN ou un SIRET (les plus pertinentes
 * d'abord). `exact` : la requête est un numéro complet et la société lui
 * correspond — aucun doute possible sur la société visée.
 */
export async function chercherSocietes(
  requete: string,
  max = 5
): Promise<{ resultats: SocieteTrouvee[]; exact: boolean }> {
  const vide = { resultats: [], exact: false };
  const q = requete.trim();
  if (q.length < 2) return vide;
  const chiffres = chiffresDe(q);
  const numero = chiffres === q.replace(/\s/g, "");
  const parSiret = numero && chiffres.length === 14;
  const parSiren = numero && chiffres.length === 9;
  const url =
    "https://recherche-entreprises.api.gouv.fr/search?q=" +
    encodeURIComponent(parSiret || parSiren ? chiffres : q) +
    "&page=1&per_page=10";
  try {
    const res = await fetch(url);
    if (!res.ok) return vide;
    const tous = ((await res.json()) as { results?: Societe[] }).results ?? [];
    if (parSiret) {
      const r = tous.filter((x) => x.siren === chiffres.slice(0, 9))[0];
      return r ? { resultats: [{ societe: r, siret: chiffres }], exact: true } : vide;
    }
    if (parSiren) {
      const r = tous.filter((x) => x.siren === chiffres)[0];
      return r ? { resultats: [{ societe: r }], exact: true } : vide;
    }
    return { resultats: tous.slice(0, max).map((societe) => ({ societe })), exact: false };
  } catch {
    return vide;
  }
}

/** Recherche une société par nom, SIREN ou SIRET. Un numéro doit correspondre exactement. */
export async function chercherSociete(requete: string): Promise<SocieteTrouvee | null> {
  const { resultats } = await chercherSocietes(requete, 1);
  return resultats[0] ?? null;
}

/** La société est-elle fermée (radiée, cessée) selon le registre ? */
export function estFermee(societe: Societe): boolean {
  return societe.etat_administratif === "C" || societe.siege?.etat_administratif === "F";
}

function etablissementDe(societe: Societe, siret?: string): Etablissement | null {
  if (siret) {
    const candidats = (societe.matching_etablissements ?? []).concat(societe.siege ? [societe.siege] : []);
    const trouve = candidats.filter((e) => chiffresDe(e.siret ?? "") === siret)[0];
    if (trouve) return trouve;
  }
  return societe.siege ?? (societe.matching_etablissements ?? [])[0] ?? null;
}

function adresseDe(etab: Etablissement): string | null {
  if (etab.adresse && etab.adresse.trim()) return etab.adresse.trim();
  const voie = [etab.numero_voie, etab.type_voie, etab.libelle_voie].filter((x) => x && x.trim()).join(" ").trim();
  const ville = [etab.code_postal, etab.libelle_commune].filter((x) => x && x.trim()).join(" ").trim();
  return [voie, ville].filter(Boolean).join(", ") || null;
}

const nomPropre = (valeur: string): string =>
  valeur.toLowerCase().replace(/(^|[\s'-])([a-zà-ÿ])/g, (_m, sep: string, c: string) => sep + c.toUpperCase());

/** Données d'une société trouvée dans le registre. */
export function valeursSirene(societe: Societe, siret?: string): Valeurs {
  const etab = etablissementDe(societe, siret);
  const dirigeant =
    (societe.dirigeants ?? []).filter((d) => d.type_dirigeant === "personne physique")[0] ?? (societe.dirigeants ?? [])[0];
  const representant = dirigeant
    ? [dirigeant.prenoms, dirigeant.nom].filter((x) => x && x.trim()).map((x) => nomPropre((x as string).trim())).join(" ")
    : "";
  const ville = etab?.libelle_commune?.trim() || undefined;
  return nettoyer({
    denomination: societe.nom_complet || societe.nom_raison_sociale || undefined,
    forme_juridique: societe.nature_juridique ? formeJuridique[societe.nature_juridique.trim()] : undefined,
    siren: societe.siren ?? undefined,
    siret: etab?.siret ?? undefined,
    tva: tvaIntracom(societe.siren) ?? undefined,
    adresse: (etab && adresseDe(etab)) || undefined,
    code_postal: etab?.code_postal ?? undefined,
    ville,
    // Le greffe RCS correspond le plus souvent à la ville du siège (modifiable).
    rcs: ville,
    representant: representant || undefined,
    qualite: dirigeant?.qualite ?? undefined,
  });
}
