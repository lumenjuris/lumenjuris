import { prisma } from "../../prisma/singletonPrisma.js";
import type { PlanName } from "@prisma/client";
import { User } from "./classUser.js";
import { Token, INVITATION_VALIDITE_JOURS } from "./classToken.js";
import { attribuerPlan } from "./attributionPlan.js";
import { Mailer } from "../infrastructure/mailer/classMailer.js";

type InviterDTO = {
  email: string;
  prenom?: string;
  nom?: string;
  /** Absent lors d'un simple renvoi : la formule en place est conservée. */
  plan?: PlanName;
};

type InviterResultat =
  | { success: true; mailSent: boolean; lien: string }
  | { success: false; status: number; message: string };

export class Invitation {
  /**
   * Ouvre un accès à une adresse email et envoie le lien d'activation.
   * Rejouable tant que le compte n'est pas activé : le nouveau lien annule
   * le précédent.
   */
  async inviter({ email, prenom, nom, plan }: InviterDTO): Promise<InviterResultat> {
    let user = await prisma.user.findUnique({ where: { email } });

    if (user?.isBanned) {
      return { success: false, status: 409, message: "Ce compte est suspendu. Débloquez-le avant de l'inviter." };
    }
    if (user?.isVerified) {
      return {
        success: false,
        status: 409,
        message: "Cette personne a déjà un compte actif. Modifiez sa formule directement dans la liste.",
      };
    }

    if (!user) {
      // Ni mot de passe ni CGU : c'est la personne invitée qui les renseigne.
      const cree = await new User().create({
        email,
        ...(prenom ? { prenom } : {}),
        ...(nom ? { nom } : {}),
        cgu: false,
      });
      if (!cree.success || !cree.data) {
        return { success: false, status: 500, message: cree.message ?? "Le compte n'a pas pu être créé." };
      }
      user = cree.data as NonNullable<typeof user>;
    }

    if (plan && !(await attribuerPlan(user.idUser, plan))) {
      return { success: false, status: 400, message: "Cette formule n'existe pas." };
    }

    await prisma.token.updateMany({
      where: { userId: user.idUser, type: "invitation", status: "ACTIVE" },
      data: { status: "EXPIRED" },
    });
    const { token } = await new Token().createToken(user.idUser, "invitation");
    if (!token) {
      return { success: false, status: 500, message: "Le lien d'accès n'a pas pu être créé." };
    }

    const lien = `${process.env.HOST_FRONT}/invitation?token=${token}`;
    let mailSent = false;
    try {
      const envoi = await new Mailer(user.email).sendInvitation(
        lien,
        INVITATION_VALIDITE_JOURS,
        user.prenom ?? undefined,
      );
      mailSent = envoi.success;
    } catch (err) {
      console.error("[invitation] envoi échoué :", err);
    }
    return { success: true, mailSent, lien };
  }

  /**
   * Active le compte invité. Renvoie null si le lien vient d'être consommé
   * par une autre requête, ou si le compte a été activé ou suspendu entre-temps.
   */
  async accepter(idToken: number, userId: number, password: string) {
    const passwordHash = await new User().hashPassword(password);

    return prisma.$transaction(async (tx) => {
      const consomme = await tx.token.updateMany({
        where: { idToken, status: "ACTIVE" },
        data: { status: "USED" },
      });
      if (consomme.count !== 1) return null;

      const active = await tx.user.updateMany({
        where: { idUser: userId, isVerified: false, isBanned: false },
        data: { password: passwordHash, cgu: true, isVerified: true },
      });
      if (active.count !== 1) return null;

      // La formule offerte démarre à l'activation, pas à l'envoi de l'invitation.
      const abonnement = await tx.subscription.findUnique({ where: { userId } });
      if (abonnement && !abonnement.stripeSubscriptionId) {
        const now = new Date();
        const duree = abonnement.expiresAt.getTime() - abonnement.startAt.getTime();
        await tx.subscription.update({
          where: { userId },
          data: { startAt: now, expiresAt: new Date(now.getTime() + duree) },
        });
      }

      return tx.user.findUnique({ where: { idUser: userId }, select: { idUser: true, role: true } });
    });
  }
}
