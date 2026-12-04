// NOYAU : partie PURE des formulaires (sans acces aux fichiers), partagee par le serveur
// (functions/api/contact.js, chez Cloudflare) et par le build. Voir noyau/formulaires.mjs.

export const TYPES = ['texte', 'texte-long', 'email', 'telephone', 'url', 'liste', 'case', 'fichier', 'page', 'groupe'];
export const MAX_DEFAUT = { texte: 200, 'texte-long': 5000, email: 160, telephone: 40, url: 300, liste: 160, page: 200 };
export const EXTENSIONS_ADMISES = ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png'];
export const TECHNIQUES = ['formulaire', 'site_web', 'cf-turnstile-response'];

/** Tous les champs, groupes deplies, avec le groupe auquel ils appartiennent. */
export function champsAplatis(formulaire) {
  const resultat = [];
  const parcourir = (champs, groupe) => {
    for (const champ of champs ?? []) {
      if (champ.type === 'groupe') parcourir(champ.champs, champ);
      else resultat.push({ ...champ, groupe: groupe ?? null });
    }
  };
  parcourir(formulaire.champs, null);
  return resultat;
}

export const codesDe = (champ) => (champ.choix ?? []).map((c) => (typeof c === 'string' ? c : c.code));
export const maxDe = (champ) => champ.max ?? MAX_DEFAUT[champ.type] ?? 200;


/** La condition { champ: valeur } est-elle remplie par les valeurs ? */
export const remplie = (si, valeurs) => Object.entries(si ?? {}).every(([champ, valeur]) => valeurs[champ] === valeur);

const SIGNATURES = {
  pdf: [[0x25, 0x50, 0x44, 0x46]],
  doc: [[0xd0, 0xcf, 0x11, 0xe0]],
  docx: [[0x50, 0x4b, 0x03, 0x04]],
  jpg: [[0xff, 0xd8, 0xff]],
  jpeg: [[0xff, 0xd8, 0xff]],
  png: [[0x89, 0x50, 0x4e, 0x47]],
};
/** Le contenu est-il bien du format annonce par l'extension ? */
export function formatConforme(extension, octets) {
  return (SIGNATURES[extension] ?? []).some((sig) => sig.every((o, i) => octets[i] === o));
}

/**
 * Verifie un envoi contre la description.
 * recus : { nom: chaine } ; fichiers : { nom: { name, size, octets (Uint8Array, debut du fichier) } }
 * Renvoie { erreur, champ } ou { valeurs, piecesJointes: [{ champ, extension }] }.
 */
export function validerEnvoi(formulaire, recus, fichiers = {}) {
  const champs = champsAplatis(formulaire);
  const connus = new Set([...champs.map((c) => c.nom), ...TECHNIQUES]);
  for (const nom of [...Object.keys(recus), ...Object.keys(fichiers)]) {
    if (!connus.has(nom)) return { erreur: 'champs-invalides', champ: nom };
  }
  const valeurs = {};
  for (const c of champs) if (c.type !== 'fichier') valeurs[c.nom] = String(recus[c.nom] ?? '').trim();
  // Regles « si ... alors ... » : appliquees aussi cote serveur.
  for (const r of formulaire.regles ?? []) if (remplie(r.si, valeurs)) Object.assign(valeurs, r.alors);
  const piecesJointes = [];
  for (const c of champs) {
    const actif = !c.groupe?.si || remplie(c.groupe.si, valeurs);
    if (!actif) { delete valeurs[c.nom]; continue; }
    const invalide = { erreur: 'champs-invalides', champ: c.nom };
    if (c.type === 'fichier') {
      const f = fichiers[c.nom];
      if (!f || !f.size) { if (c.obligatoire) return invalide; continue; }
      const extension = String(f.name).split('.').pop().toLowerCase();
      if (!(c.extensions ?? []).includes(extension)) return { erreur: 'fichier-refuse', champ: c.nom };
      if (f.size > (c.maxMo ?? 5) * 1024 * 1024) return { erreur: 'fichier-refuse', champ: c.nom };
      if (!formatConforme(extension, f.octets)) return { erreur: 'fichier-refuse', champ: c.nom };
      piecesJointes.push({ champ: c.nom, extension });
      continue;
    }
    const v = valeurs[c.nom];
    if (c.type === 'case') { valeurs[c.nom] = v ? 'oui' : 'non'; if (c.obligatoire && !v) return invalide; continue; }
    if (!v) { if (c.obligatoire) return invalide; continue; }
    if (v.length > maxDe(c) || (c.min && v.length < c.min)) return invalide;
    if (c.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return invalide;
    if (c.type === 'telephone' && !/^[0-9+().\s-]{6,40}$/.test(v)) return invalide;
    if (c.type === 'url' && !/^https?:\/\/\S+$/.test(v)) return invalide;
    if (c.type === 'liste' && !codesDe(c).includes(v)) return invalide;
  }
  return { valeurs, piecesJointes };
}

const libelleChoix = (c, code) => {
  const choix = (c.choix ?? []).find((x) => (typeof x === 'string' ? x : x.code) === code);
  return typeof choix === 'string' ? choix : choix?.libelle ?? code;
};
/** Valeur lisible d'un champ (libelle du choix pour une liste). */
export function lisible(formulaire, nom, valeurs) {
  const c = champsAplatis(formulaire).find((x) => x.nom === nom);
  const v = valeurs[nom] ?? '';
  return c?.type === 'liste' && v ? libelleChoix(c, v) : v;
}

/** {champ} ; {a|b c} : la premiere alternative non vide (« b c » = valeurs jointes). */
export function remplir(modele, formulaire, valeurs) {
  return modele.replace(/\{([^}]+)\}/g, (_, expr) => {
    for (const alternative of expr.split('|')) {
      const texte = alternative.trim().split(/\s+/).map((n) => lisible(formulaire, n, valeurs)).filter(Boolean).join(' ');
      if (texte) return texte;
    }
    return '';
  }).replace(/\s+([—-])\s+$/, '').replace(/\s+[—-]\s+(?=[—-]|$)/g, '').trim();
}

/** Objet, corps et nom des pieces jointes du mail. */
export function construireMail(formulaire, valeurs, { date, nomsFichiers = {} } = {}) {
  const objetSi = (formulaire.objets ?? []).find((o) => remplie(o.si, valeurs));
  const objet = remplir(objetSi?.objet ?? formulaire.objet ?? 'Message du site', formulaire, valeurs);
  const lignes = [];
  const ecrire = (champs) => {
    for (const c of champs) {
      if (c.type === 'groupe') {
        if (c.si && !remplie(c.si, valeurs)) continue;
        lignes.push('', String(c.libelle ?? c.nom).toUpperCase());
        ecrire(c.champs);
        continue;
      }
      if (c.type === 'fichier') { lignes.push(`${c.libelle} : ${nomsFichiers[c.nom] ?? 'aucun'}`); continue; }
      const texte = lisible(formulaire, c.nom, valeurs);
      if (c.type === 'texte-long') lignes.push('', `${c.libelle} :`, texte || '(vide)');
      else lignes.push(`${c.libelle ?? 'Page d\'origine'} : ${texte || '(vide)'}`);
    }
  };
  ecrire(formulaire.champs);
  if (date) lignes.push('', `Envoyé le ${date}`);
  return { objet, texte: lignes.join('\n').trim() };
}

/** Nom d'une piece jointe : nomFichier rempli (« CV-{prenom}-{nom} »), sans caracteres genants. */
export function nomPieceJointe(champ, formulaire, valeurs, extension) {
  const base = remplir(champ.nomFichier ?? champ.nom, formulaire, valeurs)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base || champ.nom}.${extension}`;
}

/** Changements de destinataires, a montrer au client avant la mise en ligne (une faute de frappe fait partir les demandes dans le vide). */
export function comparerDestinataires(avant, apres) {
  const lignes = [];
  for (const nom of [...new Set([...Object.keys(avant), ...Object.keys(apres)])].sort()) {
    if (avant[nom] === apres[nom]) continue;
    lignes.push(`DESTINATAIRE A CONFIRMER AVEC LE CLIENT - formulaire "${nom}" : ${avant[nom] ?? '(adresse par defaut)'} -> ${apres[nom] ?? '(adresse par defaut)'}`);
  }
  return lignes;
}
