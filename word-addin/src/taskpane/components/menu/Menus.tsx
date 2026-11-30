import * as React from "react";
import { FiChevronRight, FiEdit3, FiLayers, FiMessageSquare, FiSearch } from "react-icons/fi";

/** Vues accessibles depuis le menu ("" = accueil : choix de l'outil). */
export type Page = "" | "analyzer" | "generateurContract" | "templateLibrary" | "templateImport" | "chatJuridique";

interface MenusProps {
  currentPage: Page;
  setCurrentPage: (page: Page) => void;
}

const ITEMS: { page: Exclude<Page, "">; label: string; description: string; icon: React.ReactNode }[] = [
  {
    page: "analyzer",
    label: "Analyser un contrat",
    description: "Détecter et surligner les clauses à risque du document ouvert.",
    icon: <FiSearch />,
  },
  {
    page: "generateurContract",
    label: "Créer un contrat de zéro",
    description: "Faire rédiger un contrat par l'IA à partir de votre besoin.",
    icon: <FiEdit3 />,
  },
  {
    page: "templateLibrary",
    label: "Créer un contrat depuis un modèle",
    description: "Insérer un de vos modèles de contrat et remplir ses champs.",
    icon: <FiLayers />,
  },
  {
    page: "chatJuridique",
    label: "Poser une question juridique",
    description: "Chat juridique : droit du travail, contrats, jurisprudence.",
    icon: <FiMessageSquare />,
  },
];

/** Écrans atteints depuis un outil, sans entrée à eux sur l'accueil. */
const SOUS_ECRANS: Partial<Record<Page, string>> = {
  // L'import se lance depuis « Créer un contrat depuis un modèle ».
  templateImport: "Importer un modèle",
};

/**
 * Menu principal. Accueil (juste après la connexion) : une seule question et
 * une ligne par outil, sans texte d'explication (il reste en info-bulle).
 * Une fois un outil ouvert : barre compacte, retour à l'accueil + nom de l'outil.
 */
export const Menus = ({ currentPage, setCurrentPage }: MenusProps) => {
  if (currentPage === "") {
    return (
      <nav className="lj-home" aria-label="Outils Lumen Juris">
        <h2 className="lj-home-title">Que souhaitez-vous faire ?</h2>
        <div className="lj-home-list">
          {ITEMS.map((item) => (
            <button
              key={item.page}
              type="button"
              className="lj-home-item"
              title={item.description}
              onClick={() => setCurrentPage(item.page)}
            >
              <span className="lj-home-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="lj-home-label">{item.label}</span>
              <FiChevronRight className="lj-home-chevron" aria-hidden="true" />
            </button>
          ))}
        </div>
      </nav>
    );
  }

  const item = ITEMS.find((entry) => entry.page === currentPage);
  const current = item ? item.label : SOUS_ECRANS[currentPage];

  return (
    <nav className="lj-menu-tabs" aria-label="Outils Lumen Juris">
      <button type="button" className="lj-menu-tab lj-menu-back" onClick={() => setCurrentPage("")}>
        ‹ Accueil
      </button>
      {current && <span className="lj-menu-tab active lj-menu-current">{current}</span>}
    </nav>
  );
};
