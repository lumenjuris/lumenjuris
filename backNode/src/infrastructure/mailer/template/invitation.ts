// Mail envoyé quand un administrateur ouvre un accès depuis le monitoring
// (route admin POST /users/invite).

const FONT = "font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;";

const echapper = (texte: string) =>
  texte
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const templateInvitation = (
  lien: string,
  email: string,
  validiteJours: number,
  prenom?: string,
) => `
    <tr>
      <td style="padding:40px 40px 0;">
        <p style="margin:0 0 10px; ${FONT} font-size:11px; font-weight:600; color:#2563EB; letter-spacing:1.5px; text-transform:uppercase;">
          Votre accès est prêt
        </p>
        <h1 style="margin:0 0 20px; font-family:'Newsreader',Georgia,'Times New Roman',serif; font-size:28px; font-weight:400; color:#0A2540; line-height:1.25;">
          Bienvenue sur Lumen Juris
        </h1>
        <p style="margin:0 0 24px; ${FONT} font-size:15px; line-height:1.7; color:#374151;">
          Bonjour${prenom ? ` <strong>${echapper(prenom)}</strong>` : ""},<br>
          Un accès à Lumen Juris vient de vous être ouvert avec l'adresse
          <strong>${echapper(email)}</strong>. Il vous reste à choisir votre mot de passe pour commencer.
        </p>
      </td>
    </tr>
    <tr>
      <td style="padding:0 40px 32px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="border-radius:8px; background-color:#2C3A5E;">
            <a href="${lien}" style="display:inline-block; padding:14px 32px; ${FONT} font-size:15px; font-weight:600; color:#ffffff; text-decoration:none; border-radius:8px;">
              Activer mon accès &rarr;
            </a>
          </td>
        </tr></table>
      </td>
    </tr>
    <tr>
      <td style="padding:0 40px 24px;">
        <p style="margin:0 0 6px; ${FONT} font-size:12px; font-weight:600; color:#6b7280;">Le bouton ne fonctionne pas ?</p>
        <p style="margin:0; font-family:'Courier New',monospace; font-size:11px; color:#4b5563; word-break:break-all; line-height:1.6;">${lien}</p>
      </td>
    </tr>
    <tr>
      <td style="padding:0 40px 8px;">
        <p style="margin:0; ${FONT} font-size:13px; color:#6b7280; line-height:1.6;">
          Ce lien est personnel et valable ${validiteJours} jours. Si vous n'attendiez pas ce message, ignorez-le :
          le compte ne sera pas activé.
        </p>
      </td>
    </tr>
  `;
