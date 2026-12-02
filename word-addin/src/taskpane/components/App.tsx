import * as React from "react";
import LoginScreen from "./auth/LoginScreen";
import { Menus, Page } from "./menu/Menus";
import Analyzer from "./analyzer/Analyzer";
import ContractGeneration from "./contractGeneration/ContractGeneration";
import TemplateLibrary from "./templates/TemplateLibrary";
import LegalChat from "./chat/LegalChat";
import SignaturePanel from "./signature/SignaturePanel";
import { Status } from "./common/StatusMessage";
import { clearToken, getToken, wakeEngines } from "../core/lumenService";

/** Outils d'IA gardés en mémoire une fois ouverts (voir plus bas). */
type KeptTool = "analyzer" | "generateurContract" | "chatJuridique" | "signature";

const AUCUN_OUTIL: Record<KeptTool, boolean> = { analyzer: false, generateurContract: false, chatJuridique: false, signature: false };

/**
 * Racine du volet : connexion obligatoire, puis menu + vue choisie
 * (`currentPage`). Chaque fonctionnalité gère son propre état.
 */
const App: React.FC = () => {
  const [authed, setAuthed] = React.useState<boolean>(() => Boolean(getToken()));
  const [loginNotice, setLoginNotice] = React.useState<Status | null>(null);
  const [currentPage, setCurrentPage] = React.useState<Page>("");
  // L'analyse et la rédaction restent montées (masquées) quand on revient à
  // l'accueil ou qu'on change d'outil : sinon leurs résultats — parfois deux
  // minutes d'IA, et un crédit — étaient perdus et à refaire.
  const [opened, setOpened] = React.useState<Record<KeptTool, boolean>>(AUCUN_OUTIL);

  // Dès que l'utilisateur est connecté, on réveille les moteurs endormis par
  // l'hébergeur, pour que sa première action n'attende pas leur démarrage.
  React.useEffect(() => {
    if (authed) wakeEngines();
  }, [authed]);

  const openPage = (page: Page) => {
    if (page === "analyzer" || page === "generateurContract" || page === "chatJuridique" || page === "signature") {
      setOpened((prev) => (prev[page] ? prev : { ...prev, [page]: true }));
    }
    if (page !== "") wakeEngines(); // volet resté ouvert longtemps : les moteurs se sont rendormis
    setCurrentPage(page);
  };

  /** Session invalide ou déconnexion volontaire : retour à l'écran de connexion. */
  const signOut = (notice: Status | null) => {
    clearToken();
    setLoginNotice(notice);
    setAuthed(false);
    setCurrentPage("");
    // Rien d'un compte ne doit rester en mémoire pour le suivant.
    setOpened(AUCUN_OUTIL);
  };

  /* ---------- Connexion obligatoire (première exécution) ---------- */
  if (!authed) {
    return (
      <LoginScreen
        notice={loginNotice}
        onSignedIn={() => {
          setLoginNotice(null);
          setAuthed(true);
        }}
      />
    );
  }

  /* ---------- Menu + vue courante ---------- */
  return (
    <main className="lj-content">
      <header className="lj-topbar">
        <button type="button" className="lj-logout lj-topbar-brand" onClick={() => openPage("")} title="Accueil">
          <img src="assets/icon-64.png" alt="" />
          Lumen Juris
        </button>
        <button type="button" className="lj-logout" onClick={() => signOut(null)}>
          Se déconnecter
        </button>
      </header>

      <Menus currentPage={currentPage} setCurrentPage={openPage} />

      {opened.analyzer && (
        <div hidden={currentPage !== "analyzer"}>
          <Analyzer active={currentPage === "analyzer"} onSessionExpired={signOut} />
        </div>
      )}
      {opened.generateurContract && (
        <div hidden={currentPage !== "generateurContract"}>
          <ContractGeneration onSessionExpired={signOut} />
        </div>
      )}
      {opened.chatJuridique && (
        <div hidden={currentPage !== "chatJuridique"}>
          <LegalChat onSessionExpired={signOut} />
        </div>
      )}
      {opened.signature && (
        <div hidden={currentPage !== "signature"}>
          <SignaturePanel onSessionExpired={signOut} />
        </div>
      )}
      {currentPage === "templateLibrary" && (
        <TemplateLibrary onSessionExpired={signOut} />
      )}
    </main>
  );
};

export default App;
