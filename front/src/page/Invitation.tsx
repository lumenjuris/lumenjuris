import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Check, Loader2, ShieldAlert } from "lucide-react";
import { fetchProxy } from "../utils/fetchProxy";
import { useUserStore } from "../store/userStore";

const ERREUR_RESEAU = "Une erreur est survenue, veuillez réessayer.";
const CHAMP = "border-2 border-border w-full rounded-lg h-10 px-4 mt-1 font-normal";

async function appeler(chemin: string, corps: unknown) {
  const res = await fetchProxy(`/api/user/invitation/${chemin}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corps),
  });
  const reponse = await res.json().catch(() => null);
  if (!res.ok || !reponse?.success) throw new Error(reponse?.message || ERREUR_RESEAU);
  return reponse;
}

/** Arrivée depuis l'email d'invitation : choix du mot de passe, puis entrée directe. */
export const Invitation = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const navigate = useNavigate();
  const fetchUser = useUserStore((state) => state.fetchUser);

  const [invite, setInvite] = useState<{ email: string; prenom: string | null } | null>(null);
  const [lienErreur, setLienErreur] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [cgu, setCgu] = useState(false);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState("");

  useEffect(() => {
    let actif = true;
    appeler("verify", { token })
      .then((r) => { if (actif) setInvite(r.data); })
      .catch((e: Error) => { if (actif) setLienErreur(e.message || ERREUR_RESEAU); });
    return () => { actif = false; };
  }, [token]);

  const criteres = [
    { libelle: "8 caractères minimum", rempli: password.length >= 8 },
    { libelle: "Une majuscule", rempli: /[A-Z]/.test(password) },
    { libelle: "Un chiffre", rempli: /[0-9]/.test(password) },
    { libelle: "Un caractère spécial", rempli: /[^a-zA-Z0-9]/.test(password) },
  ];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErreur("");
    if (!criteres.every((c) => c.rempli)) return setErreur("Le mot de passe ne remplit pas tous les critères.");
    if (password !== confirmation) return setErreur("Les mots de passe ne sont pas identiques.");
    if (!cgu) return setErreur("Acceptez les conditions générales d'utilisation pour continuer.");

    setEnvoi(true);
    try {
      await appeler("accept", { token, password, cgu });
      await fetchUser();
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setErreur(err instanceof Error ? err.message : ERREUR_RESEAU);
      setEnvoi(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4 py-10">
      <div className="max-w-md w-full space-y-6">
        {lienErreur ? (
          <div className="text-center space-y-4">
            <ShieldAlert className="w-10 h-10 text-red-400 mx-auto" strokeWidth={1.5} />
            <h1 className="text-2xl font-semibold text-foreground">Lien indisponible</h1>
            <p className="text-muted-foreground">{lienErreur}</p>
            <Link to="/dashboard" className="inline-flex h-10 px-6 items-center rounded-lg font-semibold text-white bg-black hover:bg-black/80">
              Aller sur Lumen Juris
            </Link>
          </div>
        ) : !invite ? (
          <Loader2 className="w-8 h-8 animate-spin mx-auto text-muted-foreground" aria-label="Chargement" />
        ) : (
          <>
            <div className="text-center space-y-2">
              <h1 className="text-3xl font-semibold tracking-tight text-foreground">
                Bienvenue{invite.prenom ? ` ${invite.prenom}` : ""}
              </h1>
              <p className="text-muted-foreground">
                Choisissez un mot de passe pour activer votre accès à Lumen Juris.
              </p>
            </div>
            <form onSubmit={submit} className="space-y-4">
              <label className="block text-sm font-medium">
                Adresse email
                <input type="email" autoComplete="username" value={invite.email} readOnly className={`${CHAMP} bg-gray-50 text-muted-foreground`} />
              </label>
              <label className="block text-sm font-medium">
                Mot de passe
                <input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={CHAMP} />
              </label>
              <ul className="grid grid-cols-2 gap-1 text-xs">
                {criteres.map((c) => (
                  <li key={c.libelle} className={`flex items-center gap-1 ${c.rempli ? "text-green-700" : "text-muted-foreground"}`}>
                    <Check className={`w-3 h-3 ${c.rempli ? "" : "opacity-30"}`} /> {c.libelle}
                  </li>
                ))}
              </ul>
              <label className="block text-sm font-medium">
                Confirmer le mot de passe
                <input type="password" autoComplete="new-password" required value={confirmation} onChange={(e) => setConfirmation(e.target.value)} className={CHAMP} />
              </label>
              <label className="flex items-start gap-2 text-sm text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={cgu} onChange={(e) => setCgu(e.target.checked)} className="mt-1" />
                <span>
                  J'accepte les{" "}
                  <a href="https://www.lumenjuris.com/conditions-generales-dutilisation/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                    conditions générales d'utilisation
                  </a>{" "}
                  de Lumen Juris.
                </span>
              </label>
              {erreur && <p role="alert" className="text-sm text-red-600">{erreur}</p>}
              <button type="submit" disabled={envoi} className="w-full h-10 rounded-lg font-semibold text-white bg-black hover:bg-black/80 disabled:opacity-50">
                {envoi ? "Activation…" : "Activer mon accès"}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
