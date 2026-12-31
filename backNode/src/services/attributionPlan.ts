import { prisma } from "../../prisma/singletonPrisma.js";
import { PlanName, PlanInterval } from "@prisma/client";

/** Date de fin d'une formule attribuée à la main depuis le monitoring. */
export function calculerExpiration(planName: PlanName, now: Date): Date {
  if (planName === PlanName.Freemium) return new Date("2099-12-31T23:59:59.999Z");
  const date = new Date(now);
  if (planName === PlanName.Betatesteur) date.setMonth(date.getMonth() + 2);
  else if (planName.endsWith("_annuel")) date.setFullYear(date.getFullYear() + 1);
  else date.setMonth(date.getMonth() + 1);
  return date;
}

/**
 * Attribue une formule et ses crédits à un utilisateur.
 * Renvoie null si la formule n'existe pas en base.
 *
 * Un abonnement payé chez Stripe continue d'être facturé : on ne touche donc
 * JAMAIS à stripeSubscriptionId / stripePriceId ici (les effacer rendrait
 * l'abonnement introuvable pour les webhooks de renouvellement).
 */
export async function attribuerPlan(userId: number, planName: PlanName) {
  // L'intervalle est porté par le nom de la formule (ex : Starter_annuel).
  const interval = planName.endsWith("_annuel") ? PlanInterval.yearly : PlanInterval.monthly;
  const plan = await prisma.plan.findUnique({
    where: { name_interval: { name: planName, interval } },
  });
  if (!plan) return null;

  const now = new Date();
  const expiresAt = calculerExpiration(planName, now);
  const quotas = plan.creditsIncluded ?? {};
  const abonnement = { planId: plan.idPlan, status: "ACTIVE" as const, startAt: now, expiresAt };

  await prisma.$transaction([
    prisma.subscription.upsert({
      where: { userId },
      create: { userId, ...abonnement, stripeSubscriptionId: null, stripePriceId: null },
      update: abonnement,
    }),
    prisma.userCredit.upsert({
      where: { userId },
      create: { userId, quotas },
      update: { quotas },
    }),
  ]);

  return { plan, expiresAt };
}
