// Formulaires du site (Cloudflare Pages Function) : un seul point d'envoi pour tous les formulaires.
// Chaque envoi est verifie contre SA description (noyau/formulaires.mjs), compilee a chaque build
// dans functions/_genere/formulaires.json : un champ inconnu, manquant, trop long ou un fichier
// deguise est refuse avant tout envoi de mail.
//
// Variables a definir dans Cloudflare Pages (voir INSTALLATION.md du depot usine) :
//   CONTACT_MODE        "simulation" = verifier sans rien envoyer (tests locaux et CI)
//   CONTACT_EMAIL       destinataire par defaut ; un formulaire peut avoir le sien dans
//                       src/donnees/destinataires.json, dans un domaine autorise (site.config.json)
//   CONTACT_EXPEDITEUR  adresse d'expedition validee chez le fournisseur de mail
//   RESEND_API_KEY      cle du fournisseur de mail (Resend)
//   TURNSTILE_SECRET    cle secrete du captcha (facultatif)
//   CONTACT_JETON_TEST  secret partage avec la CI pour le test apres deploiement
//   CONTACT_EMAIL_TEST  boite qui recoit les envois de test (jamais le client)
// En-tetes de test (avec CONTACT_JETON_TEST) : x-test-contact ; x-test-envoi: non = verifier sans envoyer.

import donnees from '../_genere/formulaires.json';
import { champsAplatis, construireMail, nomPieceJointe, validerEnvoi } from '../../noyau/formulaires-commun.mjs';

const reponse = (corps, statut = 200) =>
  new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

const enBase64 = (octets) => {
  let binaire = '';
  for (let i = 0; i < octets.length; i += 0x8000) binaire += String.fromCharCode(...octets.subarray(i, i + 0x8000));
  return btoa(binaire);
};

export async function onRequestPost({ request, env }) {
  let donneesRecues;
  try {
    donneesRecues = await request.formData();
  } catch {
    return reponse({ ok: false, erreur: 'requete-illisible' }, 400);
  }

  const recus = {};
  const fichiers = {};
  for (const [nom, valeur] of donneesRecues.entries()) {
    if (typeof valeur === 'string') recus[nom] = valeur;
    else if (valeur.size > 0) fichiers[nom] = valeur;
  }

  const nomFormulaire = String(recus.formulaire ?? 'contact');
  const formulaire = donnees.formulaires[nomFormulaire];
  if (!formulaire) return reponse({ ok: false, erreur: 'formulaire-inconnu' }, 422);

  // Champ piege : un robot le remplit, un humain ne le voit pas.
  if (String(recus.site_web ?? '') !== '') return reponse({ ok: true });

  const descriptionsFichiers = {};
  for (const [nom, f] of Object.entries(fichiers)) {
    descriptionsFichiers[nom] = { name: f.name, size: f.size, octets: new Uint8Array(await f.slice(0, 8).arrayBuffer()) };
  }
  const verifie = validerEnvoi(formulaire, recus, descriptionsFichiers);
  if (verifie.erreur) return reponse({ ok: false, erreur: verifie.erreur, champ: verifie.champ }, 422);
  const { valeurs, piecesJointes } = verifie;

  const estTest =
    Boolean(env.CONTACT_JETON_TEST) && request.headers.get('x-test-contact') === env.CONTACT_JETON_TEST;

  if (env.CONTACT_MODE === 'simulation') return reponse({ ok: true, mode: 'simulation' });

  if (!estTest && env.TURNSTILE_SECRET) {
    const verification = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: String(recus['cf-turnstile-response'] ?? '') }),
    });
    const resultat = await verification.json().catch(() => ({}));
    if (!resultat.success) return reponse({ ok: false, erreur: 'captcha' }, 403);
  }

  const champs = champsAplatis(formulaire);
  const nomsFichiers = {};
  const attachments = [];
  for (const { champ, extension } of piecesJointes) {
    const description = champs.find((c) => c.nom === champ);
    nomsFichiers[champ] = nomPieceJointe(description, formulaire, valeurs, extension);
    attachments.push({ filename: nomsFichiers[champ], content: enBase64(new Uint8Array(await fichiers[champ].arrayBuffer())) });
  }
  const date = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long', timeStyle: 'short' }).format(new Date());
  const { objet, texte } = construireMail(formulaire, valeurs, { date, nomsFichiers });

  if (estTest && request.headers.get('x-test-envoi') === 'non') return reponse({ ok: true, mode: 'verifie', objet });

  // Defense en profondeur : une adresse hors des domaines autorises n'est jamais utilisee.
  const propre = donnees.destinataires[nomFormulaire];
  const domaine = String(propre ?? '').split('@').pop().toLowerCase();
  const admise = propre && (donnees.domaines ?? []).some((d) => d.toLowerCase() === domaine);
  const destinataire = estTest ? env.CONTACT_EMAIL_TEST : admise ? propre : env.CONTACT_EMAIL;
  if (!destinataire || !env.CONTACT_EXPEDITEUR || !env.RESEND_API_KEY) {
    return reponse({ ok: false, erreur: 'configuration-manquante' }, 500);
  }
  const repondreA = valeurs[champs.find((c) => c.type === 'email')?.nom];

  const envoi = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.CONTACT_EXPEDITEUR,
      to: [destinataire],
      ...(repondreA ? { reply_to: repondreA } : {}),
      subject: `${estTest ? '[TEST] ' : ''}${objet}`,
      text: texte,
      ...(attachments.length ? { attachments } : {}),
    }),
  });

  if (!envoi.ok) return reponse({ ok: false, erreur: 'envoi-refuse' }, 502);
  return reponse({ ok: true, mode: estTest ? 'test' : 'reel' });
}
