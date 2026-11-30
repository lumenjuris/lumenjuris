import { BACKEND_URL, pythonHeaders } from "../config.js";

/**
 * Appel d'un modèle GPT-5 (API « Responses » d'OpenAI), avec le même message
 * système et les mêmes réglages que la route /openai-chat-5 du moteur Python.
 *
 * Si le relais a sa propre clé (OPENAI_API_KEY dans son .env), il appelle OpenAI
 * directement. Raison : en ligne, le moteur Python tourne sous Passenger chez
 * o2switch et ne traite que 2 demandes à la fois ; l'import d'un modèle en lance
 * jusqu'à 4 en même temps, qui attendaient donc leur tour (import deux fois plus
 * long qu'en local). Sans clé, on passe par le moteur Python comme avant.
 */

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const SYSTEM_PROMPT =
  "Tu es un expert en droit français, spécialisé en contrats et analyse de clauses à risque.";
const TIMEOUT_MS = 180_000;

export interface Gpt5Request {
  prompt: string;
  model: "gpt-5.2" | "gpt-5.4-nano";
  reasoning: "none" | "low" | "medium" | "high" | "xhigh";
  verbosity: "low" | "medium" | "high";
}

export interface Gpt5Response {
  content: string;
  openai_tokens?: { model: string; input_tokens: number; output_tokens: number };
}

/**
 * @param timeoutMs Délai maximal de l'appel. 3 minutes par défaut ; l'analyse
 *   d'un très long contrat en un seul appel peut le dépasser et en demande plus.
 */
export async function callGpt5(req: Gpt5Request, timeoutMs: number = TIMEOUT_MS): Promise<Gpt5Response> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return callThroughPython(req, timeoutMs);
  try {
    return await callOpenAiDirectly(req, apiKey, timeoutMs);
  } catch (error) {
    // Clé du relais refusée par OpenAI (expirée, révoquée) : la même demande
    // repart par le moteur Python, qui a sa propre clé, plutôt que d'échouer.
    if (/^OpenAI (401|403)\b/.test((error as Error)?.message ?? "")) {
      console.error("[openai] clé du relais refusée, passage par le moteur Python");
      return callThroughPython(req, timeoutMs);
    }
    throw error;
  }
}

async function callOpenAiDirectly(req: Gpt5Request, apiKey: string, timeoutMs: number): Promise<Gpt5Response> {
  const body: Record<string, unknown> = {
    model: req.model,
    input: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: req.prompt },
    ],
    reasoning: { effort: req.reasoning },
    text: { verbosity: req.verbosity },
  };
  // Mêmes réglages que le moteur Python quand le raisonnement est désactivé.
  if (req.reasoning === "none") {
    body.temperature = 0.15;
    body.top_p = 0.95;
  }

  const res = await fetch(OPENAI_RESPONSES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`OpenAI ${res.status} ${detail.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    output?: { type?: string; content?: { type?: string; text?: string }[] }[];
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  // Équivalent de `response.output_text` du SDK Python : tous les textes produits, bout à bout.
  const content = (data.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text ?? "")
    .join("");

  return {
    content,
    openai_tokens: {
      model: req.model,
      input_tokens: data.usage?.input_tokens ?? 0,
      output_tokens: data.usage?.output_tokens ?? 0,
    },
  };
}

/**
 * Même appel que callGpt5, mais le texte est remis au fur et à mesure qu'OpenAI
 * l'écrit (`onDelta`), au lieu d'un seul bloc à la fin. La demande envoyée au
 * modèle est strictement la même (modèle, réglages, consignes) : seule la
 * livraison change. Sans clé dans le relais, on passe par le moteur Python,
 * qui ne sait pas livrer au fil de l'eau : le texte arrive alors d'un coup.
 */
export async function streamGpt5(
  req: Gpt5Request,
  onDelta: (text: string) => void,
  timeoutMs: number = TIMEOUT_MS,
): Promise<Gpt5Response> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const whole = await callThroughPython(req, timeoutMs);
    onDelta(whole.content);
    return whole;
  }

  const body: Record<string, unknown> = {
    model: req.model,
    input: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: req.prompt },
    ],
    reasoning: { effort: req.reasoning },
    text: { verbosity: req.verbosity },
    stream: true,
  };
  if (req.reasoning === "none") {
    body.temperature = 0.15;
    body.top_p = 0.95;
  }

  const res = await fetch(OPENAI_RESPONSES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new Error(`OpenAI ${res.status} ${detail.slice(0, 300)}`);
  }

  // Flux « server-sent events » : des blocs séparés par une ligne vide, chacun
  // avec une ligne `data: {json}`.
  const decoder = new TextDecoder();
  let pending = "";
  let content = "";
  let usage: { input_tokens?: number; output_tokens?: number } | undefined;

  const handleEvent = (block: string) => {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("");
    if (!data || data === "[DONE]") return;
    let event: {
      type?: string;
      delta?: string;
      response?: { usage?: { input_tokens?: number; output_tokens?: number }; error?: { message?: string } };
      message?: string;
    };
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
      content += event.delta;
      onDelta(event.delta);
    } else if (event.type === "response.completed") {
      usage = event.response?.usage;
    } else if (event.type === "response.failed" || event.type === "response.incomplete" || event.type === "error") {
      throw new Error(`OpenAI flux ${event.type} ${event.response?.error?.message ?? event.message ?? ""}`.trim());
    }
  };

  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n");
    let cut = pending.indexOf("\n\n");
    while (cut !== -1) {
      handleEvent(pending.slice(0, cut));
      pending = pending.slice(cut + 2);
      cut = pending.indexOf("\n\n");
    }
  }
  if (pending.trim()) handleEvent(pending);

  return {
    content,
    openai_tokens: {
      model: req.model,
      input_tokens: usage?.input_tokens ?? 0,
      output_tokens: usage?.output_tokens ?? 0,
    },
  };
}

async function callThroughPython(req: Gpt5Request, timeoutMs: number): Promise<Gpt5Response> {
  const res = await fetch(`${BACKEND_URL}/openai-chat-5`, {
    method: "POST",
    headers: pythonHeaders(),
    body: JSON.stringify(req),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Python openai-chat-5 ${res.status}`);
  const data = (await res.json()) as Partial<Gpt5Response>;
  return { content: data.content ?? "", openai_tokens: data.openai_tokens };
}
