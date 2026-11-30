import * as React from "react";
import {
  chercherSocietes,
  estFermee,
  GroupePartie,
  SocieteTrouvee,
  trouverParties,
  valeurPourChamp,
  Valeurs,
  valeursDuProfil,
  valeursSirene,
} from "../../core/prefill";

interface Props {
  variables: { id: string; label: string }[];
  /** Écrit les valeurs trouvées dans les champs du contrat. */
  onFill: (values: Record<string, string>) => void;
  disabled?: boolean;
}

type Etat =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "list"; resultats: SocieteTrouvee[] }
  | { kind: "done"; text: string }
  | { kind: "info"; text: string };

/** Attente après la dernière frappe avant d'interroger le registre. */
const DELAI_RECHERCHE = 350;

const nomDe = (t: SocieteTrouvee): string => t.societe.nom_complet || t.societe.nom_raison_sociale || "Société";

const detailDe = (t: SocieteTrouvee): string =>
  [
    t.societe.siren ? `SIREN ${t.societe.siren}` : "",
    t.societe.siege?.libelle_commune || "",
    estFermee(t.societe) ? "fermée" : "",
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * « Préremplir » du site, adapté au volet : une carte par partie du contrat.
 * - « C'est ma société » : les champs viennent de la fiche Lumen Juris ;
 * - saisie d'un nom, SIREN ou SIRET : les sociétés du registre officiel
 *   (SIRENE) s'affichent pendant la frappe, un clic remplit les champs ; un
 *   numéro complet et exact remplit directement.
 * Rien n'est inventé : ce qu'aucune source ne donne reste à compléter.
 */
const PrefillPanel: React.FC<Props> = ({ variables, onFill, disabled }) => {
  const parties = React.useMemo(() => trouverParties(variables), [variables]);
  const [etats, setEtats] = React.useState<Record<string, Etat>>({});
  const [recherches, setRecherches] = React.useState<Record<string, string>>({});
  // Une recherche par partie : minuterie de frappe et numéro de la dernière demande.
  const minuteries = React.useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const demandes = React.useRef<Record<string, number>>({});

  React.useEffect(
    () => () => {
      Object.keys(minuteries.current).forEach((k) => clearTimeout(minuteries.current[k]));
    },
    []
  );

  if (parties.length === 0) return null;

  const etatDe = (prefixe: string): Etat => etats[prefixe] ?? { kind: "idle" };
  const setEtat = (prefixe: string, etat: Etat) => setEtats((prev) => ({ ...prev, [prefixe]: etat }));

  /** Écrit dans les champs de la partie ce que la source connaît ; renvoie le nombre de champs remplis. */
  const remplir = (partie: GroupePartie, valeurs: Valeurs): number => {
    const out: Record<string, string> = {};
    partie.champs.forEach((champ) => {
      const valeur = valeurPourChamp(partie, champ, valeurs);
      if (valeur) out[champ.id] = valeur;
    });
    onFill(out);
    return Object.keys(out).length;
  };

  const resume = (n: number, total: number, source: string): string =>
    `${n} champ${n > 1 ? "s" : ""} sur ${total} rempli${n > 1 ? "s" : ""} depuis ${source}.`;

  const choisir = (partie: GroupePartie, trouvee: SocieteTrouvee) => {
    const n = remplir(partie, valeursSirene(trouvee.societe, trouvee.siret));
    setRecherches((prev) => ({ ...prev, [partie.prefixe]: nomDe(trouvee) }));
    setEtat(partie.prefixe, { kind: "done", text: resume(n, partie.champs.length, "le registre officiel") });
  };

  const maSociete = async (partie: GroupePartie) => {
    setEtat(partie.prefixe, { kind: "busy" });
    try {
      const valeurs = await valeursDuProfil();
      if (!valeurs) {
        setEtat(partie.prefixe, {
          kind: "info",
          text: "Votre société n'est pas renseignée sur app.lumenjuris.com : tapez son nom ci-dessous.",
        });
        return;
      }
      const n = remplir(partie, valeurs);
      setEtat(partie.prefixe, { kind: "done", text: resume(n, partie.champs.length, "votre fiche") });
    } catch {
      setEtat(partie.prefixe, { kind: "info", text: "Votre fiche n'a pas pu être lue. Réessayez dans un instant." });
    }
  };

  const saisir = (partie: GroupePartie, texte: string) => {
    const prefixe = partie.prefixe;
    setRecherches((prev) => ({ ...prev, [prefixe]: texte }));
    clearTimeout(minuteries.current[prefixe]);
    const id = (demandes.current[prefixe] = (demandes.current[prefixe] ?? 0) + 1);
    const requete = texte.trim();
    if (requete.length < 3) {
      setEtat(prefixe, { kind: "idle" });
      return;
    }
    minuteries.current[prefixe] = setTimeout(async () => {
      setEtat(prefixe, { kind: "busy" });
      const { resultats, exact } = await chercherSocietes(requete);
      if (demandes.current[prefixe] !== id) return; // l'utilisateur a continué à taper
      if (exact && resultats.length === 1) choisir(partie, resultats[0]);
      else if (resultats.length > 0) setEtat(prefixe, { kind: "list", resultats });
      else setEtat(prefixe, { kind: "info", text: "Aucune société trouvée." });
    }, DELAI_RECHERCHE);
  };

  return (
    <div className="lj-auth-card">
      <p className="lj-gen-kicker">Préremplir</p>
      {parties.map((partie) => {
        const etat = etatDe(partie.prefixe);
        return (
          <div key={partie.prefixe} className="lj-tpl-item">
            <div className="lj-prefill-head">
              <strong>{partie.libelle}</strong>
              <button
                type="button"
                className="lj-logout"
                disabled={disabled || etat.kind === "busy"}
                onClick={() => void maSociete(partie)}
              >
                C'est ma société
              </button>
            </div>
            <input
              className="lj-input"
              style={{ marginBottom: 0 }}
              placeholder="Nom, SIREN ou SIRET"
              aria-label={`Rechercher la société : ${partie.libelle}`}
              value={recherches[partie.prefixe] ?? ""}
              onChange={(e) => saisir(partie, e.target.value)}
              disabled={disabled}
              autoComplete="off"
            />
            {etat.kind === "busy" && <p className="lj-muted" style={{ margin: "6px 0 0" }}>Recherche…</p>}
            {etat.kind === "list" && (
              <ul className="lj-prefill-list" role="listbox" aria-label="Sociétés trouvées">
                {etat.resultats.map((t, i) => (
                  <li key={`${t.societe.siren ?? ""}-${i}`}>
                    <button type="button" role="option" aria-selected={false} disabled={disabled} onClick={() => choisir(partie, t)}>
                      <strong>{nomDe(t)}</strong>
                      <small>{detailDe(t)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {etat.kind === "done" && <div className="lj-status ok">{etat.text}</div>}
            {etat.kind === "info" && <div className="lj-status warn">{etat.text}</div>}
          </div>
        );
      })}
    </div>
  );
};

export default PrefillPanel;
