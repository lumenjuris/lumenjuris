import { prisma } from "../../prisma/singletonPrisma.js";
import { buildDayWindow, localDayKey } from "../utils/dayWindow.js";

// Structure d'un jour dans l'historique, renvoyée par getUsageHistory
type DayEntry = {
  date: string; // "YYYY-MM-DD"
  totalCostUsd: number;
  totalTokens: number;
  tokenInput: number;
  tokenOutput: number;
  byModel: Record<
    string,
    { tokenInput: number; tokenOutput: number; totalCostUsd: number }
  >;
};

const LLM_MODELS = [
  {
    name: "gpt-4o",
    pricePerMillionTokenInput: 2.5 * 100,
    pricePerMillionTokenOutput: 10 * 100,
  },
  {
    name: "gpt-4o-mini",
    pricePerMillionTokenInput: 0.15 * 100,
    pricePerMillionTokenOutput: 0.6 * 100,
  },
  {
    name: "gpt-5.2",
    pricePerMillionTokenInput: 1.75 * 100,
    pricePerMillionTokenOutput: 14 * 100,
  },
  {
    name: "gpt-5.4-nano",
    pricePerMillionTokenInput: 0.2 * 100,
    pricePerMillionTokenOutput: 1.25 * 100,
  },
];

export class Llm {
  /**
   * Initialisation en cours ou terminée des tarifs. Les tarifs ne changent
   * qu'avec le code : on les écrit une fois par démarrage du serveur. Ils
   * étaient réécrits (4 écritures, une douzaine de requêtes SQL) avant chaque
   * comptage de jetons, donc après chaque réponse de l'IA, et avant chaque
   * simple lecture de la consommation.
   */
  private static tarifsPrets: Promise<{ success: false; message: string } | undefined> | null = null;

  //Initialisation des models IA LLM de l'application pour monitoring
  async setLlm() {
    if (!Llm.tarifsPrets) Llm.tarifsPrets = this.ecrireTarifs();
    const resultat = await Llm.tarifsPrets;
    // Échec (base indisponible au démarrage…) : on réessaiera au prochain appel.
    if (resultat?.success === false) Llm.tarifsPrets = null;
    return resultat;
  }

  private async ecrireTarifs(): Promise<{ success: false; message: string } | undefined> {
    try {
      for (const model of LLM_MODELS) {
        await prisma.llm.upsert({
          where: { name: model.name },
          update: {
            tokenPriceInput: model.pricePerMillionTokenInput,
            tokenPriceOutput: model.pricePerMillionTokenOutput,
          },
          create: {
            name: model.name,
            tokenPriceInput: model.pricePerMillionTokenInput,
            tokenPriceOutput: model.pricePerMillionTokenOutput,
          },
        });
      }
    } catch (err) {
      console.error(err);
      return {
        success: false,
        message:
          "Une erreur est survenue lors de l'initialisation du dictionnaire de modèles LLM dans la base de données.",
      };
    }
    return undefined;
  }

  /**
   * Récupération de l'utilisation LLM pour le mois en cours.
   */
  async getCurrentUsage() {
    try {
      await this.setLlm();

      const today = new Date();
      const startAt = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
      );
      const nextDay = new Date(startAt);
      nextDay.setDate(nextDay.getDate() + 1);

      const models = await prisma.llm.findMany({
        orderBy: { name: "asc" },
        include: {
          llmUsage: {
            where: { startAt },
            take: 1,
          },
        },
      });

      const usage = models.map((model:any) => {
        const currentUsage = model.llmUsage[0];

        return {
          model: model.name,
          tokenInput: currentUsage?.tokenInput ?? 0,
          tokenOutput: currentUsage?.tokenOutput ?? 0,
          totalTokens:
            (currentUsage?.tokenInput ?? 0) + (currentUsage?.tokenOutput ?? 0),
          totalCostUsd: currentUsage ? Number(currentUsage.totalCostUsd) : 0,
          startAt: currentUsage?.startAt ?? startAt,
          expiresAt: currentUsage?.expiresAt ?? nextDay,
        };
      });

      return {
        success: true,
        usage,
      };
    } catch (err) {
      console.error(err);
      return {
        success: false,
        message:
          "Une erreur est survenue lors de la récupération de l'utilisation llm",
        usage: [],
      };
    }
  }



  /**
   * Incrementation des tokens utilisés lors du fonctionement de l'application
   * @param {string} model
   * @param {number} input
   * @param {number} output
   * @returns
   */
  async incrementUsage(
    model: string,
    input: number,
    output: number,
    userId?: number,
  ) {
    try {
      await this.setLlm();

      const llmModel = await prisma.llm.findUnique({
        where: { name: model },
      });

      if (!llmModel) {
        return {
          success: false,
          message: `Model "${model}" introuvable dans la table llm`,
        };
      }
      const { idLlm, tokenPriceInput, tokenPriceOutput } = llmModel;

      // Les prix OpenAI sont en USD par million de tokens, stockés ici en centimes.
      const totalCost =
        (input * tokenPriceInput) / 1_000_000 +
        (output * tokenPriceOutput) / 1_000_000;
      const totalCostUsd = totalCost / 100;

      const today = new Date();
      const startAt = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
      );

      const expiresAt = new Date(startAt);
      expiresAt.setDate(expiresAt.getDate() + 1);

      const incrementPayload = {
        tokenInput: { increment: input },
        tokenOutput: { increment: output },
        totalCostUsd: { increment: totalCostUsd },
      };

      await prisma.llmUsage.upsert({
        where: { llmId_startAt: { llmId: idLlm, startAt } },
        update: incrementPayload,
        create: {
          llmId: idLlm,
          startAt,
          expiresAt,
          tokenInput: input,
          tokenOutput: output,
          totalCostUsd,
        },
      });

      if (userId) {
        await prisma.userLlmUsage.upsert({
          where: { llmId_startAt_userId: { llmId: idLlm, startAt, userId } },
          update: incrementPayload,
          create: {
            llmId: idLlm,
            userId,
            startAt,
            expiresAt,
            tokenInput: input,
            tokenOutput: output,
            totalCostUsd,
          },
        });
      }

      return {
        success: true,
        message: `Les token utilisés pour le model ${model} ont été mis à jour avec succès.`,
      };
    } catch (err) {
      console.error(err);
      return {
        success: false,
        message:
          "Une erreur est survenue lors de la mise à jour de l'utilisation de token llm",
      };
    }
  }

  async getUserUsage(userId: number) {
    try {
      await this.setLlm();

      const today = new Date();
      const startAt = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
      );

      const records = await prisma.userLlmUsage.findMany({
        where: { userId, startAt },
        include: { llm: { select: { name: true } } },
      });

      const usage = records.map((r:any) => ({
        model: r.llm.name,
        tokenInput: r.tokenInput,
        tokenOutput: r.tokenOutput,
        totalTokens: r.tokenInput + r.tokenOutput,
        totalCostUsd: Number(r.totalCostUsd),
        startAt: r.startAt,
        expiresAt: r.expiresAt,
      }));

      return { success: true, usage };
    } catch (err) {
      console.error(err);
      return {
        success: false,
        message:
          "Une erreur est survenue lors de la récupération de l'utilisation llm utilisateur",
        usage: [],
      };
    }
  }

  async getAllUsersUsage() {
    try {
      // Fenêtre glissante des 30 derniers jours (aujourd'hui inclus).
      // On ne se limite pas à la seule journée courante, sinon le classement
      // est vide dès qu'aucun utilisateur n'a consommé de LLM aujourd'hui.
      const today = new Date();
      const todayStart = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
      );
      const from = new Date(todayStart);
      from.setDate(from.getDate() - 29);

      const records = await prisma.userLlmUsage.findMany({
        where: { startAt: { gte: from } },
        include: {
          llm: { select: { name: true } },
          user: {
            select: { idUser: true, email: true, nom: true, prenom: true },
          },
        },
        orderBy: { totalCostUsd: "desc" },
      });

      const usage = records.map((r:any) => ({
        userId: r.userId,
        email: r.user.email,
        nom: r.user.nom,
        prenom: r.user.prenom,
        model: r.llm.name,
        tokenInput: r.tokenInput,
        tokenOutput: r.tokenOutput,
        totalTokens: r.tokenInput + r.tokenOutput,
        totalCostUsd: Number(r.totalCostUsd),
        startAt: r.startAt,
        expiresAt: r.expiresAt,
      }));

      return { success: true, usage };
    } catch (err) {
      console.error(err);
      return {
        success: false,
        message:
          "Une erreur est survenue lors de la récupération de l'utilisation llm par utilisateur",
        usage: [],
      };
    }
  }

  /**
   * Retourne l'historique d'utilisation LLM agrégé par jour sur les N derniers jours.
   * Les jours sans données sont renvoyés avec des zéros pour éviter les trous dans le graphe.
   * @param days Nombre de jours à couvrir (1 = aujourd'hui uniquement, 30 = le mois courant)
   */
  async getUsageHistory(days: number) {
    try {
      await this.setLlm();

      // Fenêtre commune à tous les graphes journaliers (voir dayWindow.ts) :
      // jours en heure locale, début à minuit, zéro-remplie.
      const { from, keys } = buildDayWindow(days);

      const records = await prisma.llmUsage.findMany({
        where: { startAt: { gte: from } },
        include: { llm: { select: { name: true } } },
        orderBy: { startAt: "asc" },
      });

      // Construction d'une timeline complète avec des zéros pour les jours sans données.
      // Cela garantit que le graphe côté front n'a aucun trou sur l'axe X.
      const timeline: Record<string, DayEntry> = {};
      for (const key of keys) {
        timeline[key] = {
          date: key,
          totalCostUsd: 0,
          totalTokens: 0,
          tokenInput: 0,
          tokenOutput: 0,
          byModel: {},
        };
      }

      for (const r of records) {
        // On recalcule la clé via les composantes locales de la date pour éviter
        // les décalages de fuseau horaire liés à l'ISO string (ex: UTC vs Europe/Paris)
        const key = localDayKey(r.startAt);
        if (!timeline[key]) continue;

        const entry = timeline[key];
        const cost = Number(r.totalCostUsd);
        entry.totalCostUsd += cost;
        entry.totalTokens += r.tokenInput + r.tokenOutput;
        entry.tokenInput += r.tokenInput;
        entry.tokenOutput += r.tokenOutput;
        entry.byModel[r.llm.name] = {
          tokenInput: r.tokenInput,
          tokenOutput: r.tokenOutput,
          totalCostUsd: cost,
        };
      }

      return { success: true, history: Object.values(timeline) };
    } catch (err) {
      console.error(err);
      return {
        success: false,
        message:
          "Une erreur est survenue lors de la récupération de l'historique d'utilisation LLM",
        history: [],
      };
    }
  }
}
