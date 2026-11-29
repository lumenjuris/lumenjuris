import * as React from "react";

/** Vues accessibles depuis le menu ("" = accueil : tuiles). */
export type Page = "" | "analyzer" | "generateurContract" | "templateLibrary" | "templateImport";

interface MenusProps {
  currentPage: Page;
  setCurrentPage: (page: Page) => void;
}

const ITEMS: { page: Exclude<Page, "">; label: string; description: string; icon: string }[] = [
  {
    page: "analyzer",
    label: "Analyser un contrat",
    description: "Détecter et surligner les clauses à risque du document ouvert.",
    icon: "🔍",
  },
  {
    page: "generateurContract",
    label: "Créer un contrat",
    description: "Faire rédiger un contrat par l'IA à partir de votre besoin.",
    icon: "📝",
  },
  {
    page: "templateLibrary",
    label: "Mes modèles",
    description: "Insérer un de vos modèles de contrat et remplir ses champs.",
    icon: "📚",
  },
  {
    page: "templateImport",
    label: "Importer un modèle",
    description: "Transformer le document ouvert en modèle réutilisable.",
    icon: "📥",
  },
];

/**
 * Menu principal : grandes tuiles sur l'accueil, puis barre compacte
 * (retour à l'accueil + nom de l'outil ouvert) une fois une vue ouverte.
 */
export const Menus = ({ currentPage, setCurrentPage }: MenusProps) => {
  if (currentPage === "") {
    return (
      <nav className="lj-menu-tiles" aria-label="Outils Lumen Juris">
        {ITEMS.map((item) => (
          <button key={item.page} type="button" className="lj-menu-tile" onClick={() => setCurrentPage(item.page)}>
            <span className="lj-menu-tile-icon" aria-hidden="true">{item.icon}</span>
            <div>
              <strong>{item.label}</strong>
              <span>{item.description}</span>
            </div>
          </button>
        ))}
      </nav>
    );
  }

  const current = ITEMS.find((item) => item.page === currentPage);

  return (
    <nav className="lj-menu-tabs" aria-label="Outils Lumen Juris">
      <button type="button" className="lj-menu-tab lj-menu-back" onClick={() => setCurrentPage("")}>
        ‹ Accueil
      </button>
      {current && <span className="lj-menu-tab active lj-menu-current">{current.label}</span>}
    </nav>
  );
};
