// NOYAU (reserve a Nicolas, mis a jour chez les clients) : les formulaires du site.
//
// Le client DECRIT ses formulaires dans src/donnees/formulaires.json (facultatif) ; le noyau les
// affiche (<Formulaire nom="..." />), et le serveur (functions/api/contact.js) verifie chaque envoi
// contre la MEME description, compilee a chaque build dans functions/_genere/formulaires.json.
// Les destinataires sont dans src/donnees/destinataires.json (au client) :
// {"contact": "...", "devis": "...", "candidature": "..."}. Une adresse n'est admise que dans un
// domaine de site.config.json "domainesDestinataires" (reserve a Nicolas) : contre la faute de frappe
// et contre un detournement des demandes. Sans destinataire : CONTACT_EMAIL (Cloudflare).
// Le site de TEST ignore ces adresses : ses messages vont toujours a CONTACT_EMAIL du site de test.
//
// Format d'un formulaire (voir aussi CLAUDE.md, « Les formulaires ») :
// {
//   "bouton": "Envoyer ma demande", "merci": "...", "mention": "...", "lienMention": "/confidentialite/",
//   "objet": "Demande de devis - {besoin} - {code_postal}",   // {champ} ; {a|b c} = a, sinon « b c »
//   "objets": [{ "si": { "poste": "soustraitant" }, "objet": "..." }],  // facultatif, le premier qui s'applique
//   "selection": "besoin",          // champ preselectionne par <Formulaire selection="cool" /> et par l'ancre
//   "ancre": "devis",               // #devis-cool preselectionne « cool » et fait defiler jusqu'au formulaire
//   "regles": [{ "si": { "poste": "soustraitant" }, "alors": { "contrat": "Sous-traitance" } }],
//   "champs": [ { "nom", "type", "libelle", "obligatoire", "max", "min", ... }, { "type": "groupe", "si": {...}, "champs": [...] } ]
// }
// Types : texte, texte-long (lignes), email, telephone, url, liste (choix), case, fichier (extensions, maxMo,
// nomFichier), page (cache, adresse de la page), groupe (si, champs). Liste : choix = chaines, ou
// { code, libelle, titre?, sousTitre? } (titre et sous-titre remplacent le texte des elements
// [data-formulaire-titre="<nom>"] et [data-formulaire-sous-titre="<nom>"] de la page).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSIONS_ADMISES, TECHNIQUES, TYPES, champsAplatis, codesDe } from './formulaires-commun.mjs';

export * from './formulaires-commun.mjs';

// Le formulaire de contact historique : le cas le plus simple, toujours present.
export const CONTACT = {
  bouton: 'Envoyer',
  merci: 'Merci, votre message est bien parti. Nous vous répondons sous 48 heures.',
  objet: 'Message du site - {nom}',
  champs: [
    { nom: 'nom', type: 'texte', libelle: 'Votre nom', obligatoire: true, max: 120, autocomplete: 'name' },
    { nom: 'email', type: 'email', libelle: 'Votre e-mail', obligatoire: true, autocomplete: 'email' },
    { nom: 'message', type: 'texte-long', libelle: 'Votre message', obligatoire: true, min: 5, max: 5000, lignes: 6 },
  ],
};

const lireJson = (chemin) => (existsSync(chemin) ? JSON.parse(readFileSync(chemin, 'utf8')) : null);

/** Les formulaires du site : { contact, ...ceux du client }. */
export function chargerFormulaires(racine) {
  const client = lireJson(join(racine, 'src', 'donnees', 'formulaires.json')) ?? {};
  return { contact: CONTACT, ...client };
}

export function chargerDestinataires(racine) {
  return lireJson(join(racine, 'src', 'donnees', 'destinataires.json')) ?? {};
}

export function chargerDomaines(racine) {
  return lireJson(join(racine, 'site.config.json'))?.domainesDestinataires ?? [];
}

export const domaineAdmis = (adresse, domaines) => {
  const domaine = String(adresse).split('@').pop().toLowerCase();
  return domaines.some((d) => domaine === d.toLowerCase());
};

/** Ce que le serveur recoit (functions/_genere/formulaires.json). Site de test : aucun destinataire. */
export function pourServeur(racine, environnement) {
  const domaines = chargerDomaines(racine);
  const destinataires = environnement === 'dev' ? {} : chargerDestinataires(racine);
  return { formulaires: chargerFormulaires(racine), destinataires, domaines };
}

/** Verifie les descriptions. Renvoie la liste des problemes (vide = conforme). */
export function verifierFormulaires(formulaires, destinataires = {}, domaines = []) {
  const problemes = [];
  for (const [nom, f] of Object.entries(formulaires)) {
    const ici = (texte) => problemes.push(`formulaire "${nom}" : ${texte}`);
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(nom)) ici('nom invalide (minuscules, chiffres, tirets)');
    if (!Array.isArray(f.champs) || f.champs.length === 0) { ici('aucun champ'); continue; }
    const champs = champsAplatis(f);
    const noms = new Set();
    for (const c of champs) {
      if (!TYPES.includes(c.type) || c.type === 'groupe') ici(`champ "${c.nom}" : type inconnu "${c.type}"`);
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(c.nom ?? '')) ici(`champ "${c.nom}" : nom invalide (minuscules, chiffres, _)`);
      if (TECHNIQUES.includes(c.nom)) ici(`champ "${c.nom}" : nom reserve`);
      if (noms.has(c.nom)) ici(`champ "${c.nom}" en double`);
      noms.add(c.nom);
      if (c.type !== 'page' && !c.libelle) ici(`champ "${c.nom}" : libelle manquant`);
      if (c.type === 'liste' && codesDe(c).length === 0) ici(`champ "${c.nom}" : liste sans choix`);
      if (c.type === 'fichier') {
        const mauvaises = (c.extensions ?? []).filter((e) => !EXTENSIONS_ADMISES.includes(e));
        if (!c.extensions?.length || mauvaises.length) ici(`champ "${c.nom}" : extensions admises ${EXTENSIONS_ADMISES.join(', ')}`);
        if (!(c.maxMo > 0 && c.maxMo <= 10)) ici(`champ "${c.nom}" : maxMo entre 0 et 10`);
      }
    }
    const verifierSi = (si, ou) => {
      for (const [champ, valeur] of Object.entries(si ?? {})) {
        const cible = champs.find((c) => c.nom === champ);
        if (!cible) ici(`${ou} : champ "${champ}" inconnu`);
        else if (cible.type === 'liste' && !codesDe(cible).includes(valeur)) ici(`${ou} : "${valeur}" n'est pas un choix de "${champ}"`);
      }
    };
    for (const g of (f.champs ?? []).filter((c) => c.type === 'groupe')) verifierSi(g.si, `groupe "${g.nom}"`);
    for (const r of f.regles ?? []) {
      verifierSi(r.si, 'regle');
      for (const [champ, valeur] of Object.entries(r.alors ?? {})) {
        const cible = champs.find((c) => c.nom === champ);
        if (!cible) ici(`regle : champ "${champ}" inconnu`);
        else if (cible.type === 'liste' && !codesDe(cible).includes(valeur)) ici(`regle : "${valeur}" n'est pas un choix de "${champ}"`);
      }
    }
    for (const o of f.objets ?? []) verifierSi(o.si, 'objet conditionnel');
    for (const modele of [f.objet, ...(f.objets ?? []).map((o) => o.objet)].filter(Boolean)) {
      for (const m of modele.matchAll(/\{([^}]+)\}/g)) {
        for (const n of m[1].split(/[|\s]+/).filter(Boolean)) if (!noms.has(n)) ici(`objet : champ "${n}" inconnu`);
      }
    }
    if (f.selection && !champs.some((c) => c.nom === f.selection && c.type === 'liste')) ici(`selection : "${f.selection}" n'est pas une liste`);
    if (f.ancre && !f.selection) ici('ancre sans selection');
    if (!champs.some((c) => c.type === 'email')) ici('aucun champ e-mail : impossible de repondre au visiteur');
    if (nom !== 'contact' && !destinataires[nom]) ici(`aucun destinataire : l'ajouter dans src/donnees/destinataires.json ("${nom}": "adresse@...")`);
  }
  for (const [nom, adresse] of Object.entries(destinataires)) {
    if (!formulaires[nom]) problemes.push(`destinataire pour un formulaire inexistant : "${nom}"`);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adresse)) problemes.push(`destinataire invalide pour "${nom}" : ${adresse}`);
    else if (!domaineAdmis(adresse, domaines)) {
      problemes.push(domaines.length
        ? `destinataire hors des domaines autorises pour "${nom}" : ${adresse} (autorises : ${domaines.join(', ')} ; un autre domaine passe par Nicolas)`
        : `aucun domaine autorise dans site.config.json ("domainesDestinataires") : a regler par Nicolas`);
    }
  }
  return problemes;
}

/** Un envoi valide, fabrique a partir de la description (tests et verification apres deploiement). */
export function envoiDeTest(formulaire) {
  const valeurs = {};
  for (const c of champsAplatis(formulaire)) {
    if (c.groupe?.si) continue; // groupes conditionnels : laisses fermes
    if (c.type === 'fichier' || (c.type === 'case' && !c.obligatoire)) continue;
    valeurs[c.nom] = {
      texte: 'Test', 'texte-long': 'Test automatique du formulaire.', email: 'test-automatique@example.com',
      telephone: '01 00 00 00 00', url: 'https://example.com/', liste: codesDe(c)[0], case: 'on', page: '/test/',
    }[c.type];
  }
  return valeurs;
}
