import { Request, Response, NextFunction } from "express";
import { prisma } from "../../prisma/singletonPrisma.js";

/** Dernière fois où l'on a noté l'activité de chaque utilisateur (mémoire du processus). */
const derniereActiviteNotee = new Map<number, number>();
const INTERVALLE_ACTIVITE_MS = 5 * 60 * 1000;


export async function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const rawUserId = req.headers["x-user-id"] as string | undefined;
  if (!rawUserId) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  const userId = Number(rawUserId);
  if (isNaN(userId)) {
    return res.status(400).json({success: false, message:"Invalid User ID"});
  }

  try {
    const user = await prisma.user.findUnique({
      where: { idUser: Number(userId) },
      select: { isBanned: true, idUser: true },
    });

    if (!user) {
      return res.status(401).json({success: false, message: "Utilisateur introuvable"});
    }

    if (user.isBanned) {
      return res.status(403).json({
        success: false,
        message: "Votre compte a été suspendu. Contactez l'administrateur.",
        banned: true,
      });
    }


    // Date de dernière activité : notée au plus une fois toutes les 5 minutes
    // par utilisateur, et sans faire attendre la requête. Elle était écrite
    // (transaction + relecture de la ligne) avant CHAQUE requête authentifiée.
    const maintenant = Date.now();
    if (maintenant - (derniereActiviteNotee.get(userId) ?? 0) > INTERVALLE_ACTIVITE_MS) {
      derniereActiviteNotee.set(userId, maintenant);
      void prisma.user
        .updateMany({ where: { idUser: userId }, data: { lastConnected: new Date() } })
        .catch((err: unknown) => {
          derniereActiviteNotee.delete(userId); // on réessaiera à la prochaine requête
          console.error("[authMiddleware] lastConnected :", (err as Error)?.message);
        });
    }

    req.idUser = String(userId);
    req.role = (req.headers["x-user-role"] as string) || "USER";
  } catch (err) {
    console.error("[authMiddleware] ban check error:", err);
    return res.status(500).json({success: false, message: "Erreur serveur"});
  }
  next();
}

export function authMiddlewareAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  void authMiddleware(req, res, () => {
    if (req.role !== "ADMIN") {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    next();
  });
}
