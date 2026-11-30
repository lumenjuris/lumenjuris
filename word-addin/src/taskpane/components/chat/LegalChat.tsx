import * as React from "react";
import RichText from "../common/RichText";
import StatusMessage, { Status } from "../common/StatusMessage";
import {
  askLegalChat,
  AuthError,
  ChatConversation,
  ChatMessage,
  fetchChatHistory,
  QuotaExceededError,
  saveChatConversation,
} from "../../core/lumenService";
import { getSelectionText } from "../../core/wordDocument";

interface Props {
  onSessionExpired: (notice: Status) => void;
}

/** Longueur maximale d'un passage du document joint à une question. */
const MAX_QUOTE = 4000;

const newId = (): string => `word-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Chat juridique — le même que sur la plateforme (même route, même modèle,
 * mêmes conversations : celles ouvertes ici se retrouvent sur le site, et
 * inversement). En plus, dans Word : on peut joindre à sa question le passage
 * sélectionné dans le document.
 */
const LegalChat: React.FC<Props> = ({ onSessionExpired }) => {
  const [conversations, setConversations] = React.useState<ChatConversation[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [input, setInput] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [status, setStatus] = React.useState<Status | null>(null);
  const bottomRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  // Le champ tient sur une ligne et grandit avec le texte (jusqu'à la limite fixée par le style).
  React.useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [input]);

  const active = conversations.filter((c) => c.id === activeId)[0] || null;
  const messages = active ? active.messages : [];

  // Conversations déjà tenues (sur le site ou dans Word). On démarre sur une
  // page vierge : l'historique reste à portée dans la liste.
  React.useEffect(() => {
    let alive = true;
    fetchChatHistory()
      .then((list) => {
        if (alive) setConversations((current) => current.concat(list.filter((c) => !current.some((x) => x.id === c.id))));
      })
      .catch((error) => {
        if (alive && error instanceof AuthError) {
          onSessionExpired({ kind: "warn", text: "Votre session a expiré. Reconnectez-vous pour continuer." });
        }
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (bottomRef.current && messages.length > 0) bottomRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, sending]);

  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setStatus(null);

    const base: ChatConversation = active || {
      id: newId(),
      title: text.slice(0, 40),
      createdAt: new Date().toISOString(),
      messages: [],
    };
    const history = base.messages;
    const asked: ChatConversation = {
      ...base,
      title: history.length === 0 ? text.slice(0, 40) : base.title,
      messages: history.concat([{ role: "user", text }]),
    };
    const put = (conv: ChatConversation) =>
      setConversations((list) => [conv].concat(list.filter((c) => c.id !== conv.id)));

    put(asked);
    setActiveId(asked.id);
    setInput("");
    setSending(true);
    try {
      const reply = await askLegalChat(text, history);
      const answered: ChatConversation = { ...asked, messages: asked.messages.concat([{ role: "bot", text: reply }]) };
      put(answered);
      // Enregistrement sans bloquer : un échec ne fait pas perdre la réponse affichée.
      saveChatConversation(answered).catch(() => undefined);
    } catch (error) {
      if (error instanceof AuthError) {
        onSessionExpired({ kind: "warn", text: "Votre session a expiré. Reconnectez-vous pour continuer." });
        return;
      }
      // La question n'a pas eu de réponse : on la rend à l'utilisateur pour qu'il la renvoie.
      if (history.length === 0) {
        setConversations((list) => list.filter((c) => c.id !== asked.id));
        setActiveId(null);
      } else {
        put({ ...asked, messages: history });
      }
      setInput(text);
      setStatus(
        error instanceof QuotaExceededError
          ? { kind: "warn", text: error.message }
          : { kind: "err", text: error instanceof Error && error.message ? error.message : "Service IA indisponible. Réessayez." }
      );
    } finally {
      setSending(false);
    }
  };

  const quoteSelection = async () => {
    setStatus(null);
    try {
      const selected = (await getSelectionText()).trim();
      if (!selected) {
        setStatus({ kind: "warn", text: "Sélectionnez d'abord du texte dans le document." });
        return;
      }
      const quote = selected.length > MAX_QUOTE ? `${selected.slice(0, MAX_QUOTE)}…` : selected;
      setInput((current) => `${current.trim() ? `${current.trim()}\n\n` : ""}Passage de mon document :\n« ${quote} »\n\n`);
    } catch {
      setStatus({ kind: "err", text: "Impossible de lire la sélection du document." });
    }
  };

  const bubble = (m: ChatMessage, i: number) => (
    <div key={i} className={`lj-chat-msg ${m.role}`}>
      {m.role === "bot" ? <RichText>{m.text}</RichText> : m.text}
    </div>
  );

  return (
    <section className="lj-chat" aria-label="Chat juridique">
      {conversations.length > 0 && (
        <select
          className="lj-input lj-chat-select"
          aria-label="Conversation"
          value={activeId || ""}
          onChange={(e) => {
            setActiveId(e.target.value || null);
            setStatus(null);
          }}
          disabled={sending}
        >
          <option value="">Nouvelle conversation</option>
          {conversations.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title || "Conversation"}
            </option>
          ))}
        </select>
      )}

      {(messages.length > 0 || sending) && (
        <div className="lj-chat-thread" aria-live="polite">
          {messages.map(bubble)}
          {sending && <div className="lj-chat-msg bot lj-muted">Réponse en cours…</div>}
          <div ref={bottomRef} />
        </div>
      )}

      <StatusMessage status={status} />

      <div className="lj-chat-form">
        <textarea
          ref={inputRef}
          className="lj-textarea"
          rows={1}
          aria-label="Votre question"
          placeholder="Votre question juridique…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          disabled={sending}
        />
        <button type="button" className="lj-btn small" onClick={send} disabled={sending || !input.trim()}>
          {sending ? "…" : "Envoyer"}
        </button>
      </div>
      <button
        type="button"
        className="lj-logout lj-chat-quote"
        title="Ajoute à votre question le texte que vous avez sélectionné dans le document."
        onClick={quoteSelection}
        disabled={sending}
      >
        + Citer le texte sélectionné dans Word
      </button>
    </section>
  );
};

export default LegalChat;
