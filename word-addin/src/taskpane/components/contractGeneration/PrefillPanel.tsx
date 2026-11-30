import * as React from "react";
import {
  chercherSociete,
  estFermee,
  GroupePartie,
  Societe,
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
  | { kind: "done"; text: string }
  | { kind: "found"; societe: Societe; siret?: string }
  | { kind: "info"; text: string };

/**
 * « Préremplir » du site, adapté au volet : une carte par partie du contrat.
 * - « C'est ma société » : les champs viennent de la fiche Lumen Juris ;
 * - recherche par nom, SIREN ou SIRET : les champs viennent du registre
 *   officiel (SIRENE), après confirmation de la société trouvée.
 * Rien n'est inventé : ce qu'aucune source ne donne reste à compléter.
 */
const PrefillPanel: React.FC<Props> = ({ variables, onFill, disabled }) => {
  const parties = React.useMemo(() => trouverParties(variables), [variables]);
  const [etats, setEtats] = React.useState<Record<string, Etat>>({});
  const [recherches, setRecherches] = React.useState<Record<string, string>>({});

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

  const maSociete = async (partie: GroupePartie) => {
    setEtat(partie.prefixe, { kind: "busy" });
    try {
      const valeurs = await valeursDuProfil();
      if (!valeurs) {
        setEtat(partie.prefixe, {
          kind: "info",
          text: "Votre société n'est pas encore renseignée. Ajoutez-la dans vos paramètres sur app.lumenjuris.com, ou cherchez-la ci-dessous.",
        });
        return;
      }
      const n = remplir(partie, valeurs);
      setEtat(partie.prefixe, { kind: "done", text: resume(n, partie.champs.length, "votre fiche") });
    } catch {
      setEtat(partie.prefixe, { kind: "info", text: "Votre fiche n'a pas pu être lue. Réessayez dans un instant." });
    }
  };

  const chercher = async (partie: GroupePartie) => {
    const requete = (recherches[partie.prefixe] ?? "").trim();
    if (requete.length < 2) return;
    setEtat(partie.prefixe, { kind: "busy" });
    const trouvee = await chercherSociete(requete);
    setEtat(
      partie.prefixe,
      trouvee
        ? { kind: "found", societe: trouvee.societe, siret: trouvee.siret }
        : { kind: "info", text: "Aucune société trouvée. Essayez le SIREN (9 chiffres) ou le nom exact." }
    );
  };

  return (
    <div className="lj-auth-card">
      <p className="lj-gen-kicker">Préremplir</p>
      <p className="lj-muted" style={{ margin: "0 0 8px" }}>
        Remplissez les champs d'une société en un clic, depuis votre fiche ou le registre officiel.
      </p>
      {parties.map((partie) => {
        const etat = etatDe(partie.prefixe);
        const occupe = disabled || etat.kind === "busy";
        return (
          <div key={partie.prefixe} className="lj-tpl-item">
            <strong>{partie.libelle}</strong>
            <small>{partie.champs.length} champs</small>

            {etat.kind === "found" ? (
              <>
                <p className="lj-muted" style={{ margin: "8px 0 0" }}>
                  <strong>{etat.societe.nom_complet || etat.societe.nom_raison_sociale}</strong>
                  {etat.societe.siren ? ` — SIREN ${etat.societe.siren}` : ""}
                  {etat.societe.siege?.libelle_commune ? `, ${etat.societe.siege.libelle_commune}` : ""}
                  {estFermee(etat.societe) ? " — attention : société fermée selon le registre" : ""}
                </p>
                <div className="lj-tpl-actions">
                  <button
                    type="button"
                    className="lj-btn-brand lj-tpl-use"
                    disabled={disabled}
                    onClick={() => {
                      const n = remplir(partie, valeursSirene(etat.societe, etat.siret));
                      setEtat(partie.prefixe, { kind: "done", text: resume(n, partie.champs.length, "le registre officiel") });
                    }}
                  >
                    Oui, c'est elle
                  </button>
                  <button type="button" className="lj-logout" onClick={() => setEtat(partie.prefixe, { kind: "idle" })}>
                    Non
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="lj-tpl-actions">
                  <button type="button" className="lj-btn secondary small" disabled={occupe} onClick={() => void maSociete(partie)}>
                    C'est ma société
                  </button>
                </div>
                <form
                  className="lj-tpl-actions"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void chercher(partie);
                  }}
                >
                  <input
                    className="lj-input"
                    style={{ flex: 1, minWidth: 120, marginBottom: 0 }}
                    placeholder="Nom, SIREN ou SIRET"
                    aria-label={`Rechercher la société : ${partie.libelle}`}
                    value={recherches[partie.prefixe] ?? ""}
                    onChange={(e) => setRecherches((prev) => ({ ...prev, [partie.prefixe]: e.target.value }))}
                    disabled={occupe}
                  />
                  <button type="submit" className="lj-btn secondary small" disabled={occupe}>
                    {etat.kind === "busy" ? "Recherche…" : "Chercher"}
                  </button>
                </form>
                {etat.kind === "done" && <div className="lj-status ok">{etat.text}</div>}
                {etat.kind === "info" && <div className="lj-status warn">{etat.text}</div>}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default PrefillPanel;
