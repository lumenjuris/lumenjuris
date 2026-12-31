import { useState } from "react";
import { Loader2 } from "lucide-react";
import { fetchProxy } from "../../utils/fetchProxy";
import type { FeedbackEntry } from "./FeedbackSection";

const CHAMP =
  "w-full mt-1 px-3 py-2 text-sm font-normal border border-gray-200 dark:border-gray-700 rounded-lg outline-none focus:border-indigo-300 focus:ring-2 focus:ring-indigo-50 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200";

interface Props {
  onCancel: () => void;
  onAdded: (note: FeedbackEntry) => void;
}

/** Consigne un retour reçu hors de l'application (appel, message, rendez-vous). */
export function FeedbackNoteForm({ onCancel, onAdded }: Props) {
  const [author, setAuthor] = useState("");
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const res = await fetchProxy("/api/feedback/note", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author, comment }),
      });
      const reponse = await res.json().catch(() => null);
      if (!res.ok || !reponse?.success) {
        throw new Error(reponse?.message || "La note n'a pas pu être enregistrée.");
      }
      onAdded(reponse.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur réseau");
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-4 space-y-3"
    >
      <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300">
        De qui vient ce retour ? (facultatif)
        <input
          type="text"
          autoFocus
          maxLength={150}
          placeholder="Nom, entreprise"
          value={author}
          onChange={(e) => setAuthor(e.target.value)}
          className={CHAMP}
        />
      </label>
      <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300">
        Note
        <textarea
          required
          rows={6}
          maxLength={5000}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          className={CHAMP}
        />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700"
        >
          Annuler
        </button>
        <button
          type="submit"
          disabled={saving || !comment.trim()}
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {saving && <Loader2 className="w-4 h-4 animate-spin" />}
          Enregistrer la note
        </button>
      </div>
    </form>
  );
}
