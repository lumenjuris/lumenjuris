import { useState } from "react";
import { AlertCircle, Loader2, Send } from "lucide-react";
import { fetchProxy } from "../../../utils/fetchProxy";
import type { PlanName } from "../../../utils/planMapping";

export interface InvitationEnvoyee {
  email: string;
  mailSent: boolean;
  lien: string;
}

interface InvitationDemande {
  email: string;
  prenom?: string;
  nom?: string;
  plan?: PlanName;
}

export async function envoyerInvitation(demande: InvitationDemande): Promise<InvitationEnvoyee> {
  const res = await fetchProxy("/api/admin/users/invite", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(demande),
  });
  const reponse = await res.json().catch(() => null);
  if (!res.ok || !reponse?.success) {
    throw new Error(reponse?.message || "L'invitation n'a pas pu être envoyée.");
  }
  return { email: demande.email, ...reponse.data };
}

interface Props {
  plans: Record<PlanName, string>;
  onCancel: () => void;
  onSent: (envoi: InvitationEnvoyee) => void;
}

const CHAMP =
  "w-full mt-1 px-3 py-2 text-sm font-normal text-ink border border-line rounded-lg outline-none focus:border-brand/40 focus:ring-2 focus:ring-brand/10 bg-white";

/** Ouvre un accès par adresse email : la personne reçoit un lien d'activation. */
export function InviteUserForm({ plans, onCancel, onSent }: Props) {
  const [email, setEmail] = useState("");
  const [prenom, setPrenom] = useState("");
  const [nom, setNom] = useState("");
  const [plan, setPlan] = useState<PlanName>("Betatesteur");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError("");
    try {
      onSent(await envoyerInvitation({ email: email.trim(), prenom, nom, plan }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur réseau");
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} className="bg-white rounded-card border border-line shadow-card p-5 space-y-4">
      <p className="text-sm text-ink-muted">
        La personne reçoit un email avec un lien pour choisir son mot de passe et entrer directement.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-xs font-semibold text-ink-secondary">
          Adresse email
          <input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className={CHAMP} />
        </label>
        <label className="text-xs font-semibold text-ink-secondary">
          Formule
          <select value={plan} onChange={(e) => setPlan(e.target.value as PlanName)} className={CHAMP}>
            {(Object.keys(plans) as PlanName[]).map((p) => (
              <option key={p} value={p}>{plans[p]}</option>
            ))}
          </select>
        </label>
        <label className="text-xs font-semibold text-ink-secondary">
          Prénom (facultatif)
          <input type="text" maxLength={100} value={prenom} onChange={(e) => setPrenom(e.target.value)} className={CHAMP} />
        </label>
        <label className="text-xs font-semibold text-ink-secondary">
          Nom (facultatif)
          <input type="text" maxLength={100} value={nom} onChange={(e) => setNom(e.target.value)} className={CHAMP} />
        </label>
      </div>
      {error && (
        <p role="alert" className="flex items-center gap-2 text-sm text-danger-dark">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 rounded-lg text-sm text-ink-secondary border border-line hover:bg-surface-subtle">
          Annuler
        </button>
        <button type="submit" disabled={sending} className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold bg-brand text-white hover:opacity-90 disabled:opacity-50">
          {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          Envoyer l'invitation
        </button>
      </div>
    </form>
  );
}
