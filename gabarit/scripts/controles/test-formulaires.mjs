// Teste la logique pure des formulaires (noyau/formulaires-commun.mjs) dans les deux sens :
// mail construit comme decrit, envois non conformes refuses. Lance par npm run check:hook.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparerDestinataires, construireMail, nomPieceJointe, pourServeur, validerEnvoi, verifierFormulaires } from '../../noyau/formulaires.mjs';

const F = JSON.parse(readFileSync(fileURLToPath(new URL('../../tests/fixtures/formulaires.json', import.meta.url)), 'utf8'));
const PDF = { name: 'cv.pdf', size: 20, octets: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]) };
const BASE = { poste: 'peintre', prenom: 'Jean', nom: 'Dupont', email: 'jean@example.com', presentation: 'Bonjour', consentement: 'on' };
let rates = 0;
const cas = (nom, ok) => { if (!ok) rates += 1; console.log(`${ok ? 'OK    ' : 'ECHEC '} ${nom}`); };

cas('descriptions de la page d\'essai conformes (avec destinataires)', verifierFormulaires(F, { devis: 'a@b.fr', candidature: 'c@b.fr' }, ['b.fr']).length === 0);
cas('destinataire manquant signale', verifierFormulaires(F, { devis: 'a@b.fr' }, ['b.fr']).some((p) => p.includes('candidature')));
cas('destinataire hors domaine signale', verifierFormulaires(F, { devis: 'a@b.fr', candidature: 'x@pirate.test' }, ['b.fr']).some((p) => p.includes('hors des domaines')));
cas('site de test : aucun destinataire transmis au serveur', (() => {
  const dossier = mkdtempSync(join(tmpdir(), 'formulaires-'));
  mkdirSync(join(dossier, 'src', 'donnees'), { recursive: true });
  writeFileSync(join(dossier, 'src', 'donnees', 'destinataires.json'), JSON.stringify({ contact: 'a@b.fr' }));
  writeFileSync(join(dossier, 'site.config.json'), JSON.stringify({ domainesDestinataires: ['b.fr'] }));
  const dev = pourServeur(dossier, 'dev');
  const prod = pourServeur(dossier, 'prod');
  rmSync(dossier, { recursive: true, force: true });
  return Object.keys(dev.destinataires).length === 0 && prod.destinataires.contact === 'a@b.fr' && prod.domaines[0] === 'b.fr';
})());

const devis = validerEnvoi(F.devis, { formulaire: 'devis', besoin: 'cool', nom: 'Test', telephone: '01 02', email: 'a@b.fr', code_postal: '60300' });
cas('telephone trop court refuse', devis.erreur === 'champs-invalides' && devis.champ === 'telephone');
const devisOk = validerEnvoi(F.devis, { formulaire: 'devis', besoin: 'cool', nom: 'Test', telephone: '01 02 03 04 05', email: 'a@b.fr', code_postal: '60300' });
const mailDevis = construireMail(F.devis, devisOk.valeurs, { date: '2 décembre 2026 à 10:00' });
cas('objet du devis : besoin lisible et code postal', mailDevis.objet === 'Demande de devis site web — Cool roofing (peinture réfléchissante de toiture) — 60300');
const sansCp = construireMail(F.devis, validerEnvoi(F.devis, { besoin: 'cool', nom: 'T', telephone: '0102030405', email: 'a@b.fr' }).valeurs);
cas('objet sans code postal : pas de tiret orphelin', !/—\s*$/.test(sansCp.objet));
cas('corps du devis avec date', mailDevis.texte.includes('Téléphone : 01 02 03 04 05') && mailDevis.texte.includes('Envoyé le 2 décembre 2026 à 10:00'));

const peintre = validerEnvoi(F.candidature, BASE, { cv: PDF });
const mailPeintre = construireMail(F.candidature, peintre.valeurs, { nomsFichiers: { cv: 'CV-Jean-Dupont.pdf' } });
cas('candidature : objet general', mailPeintre.objet === 'Candidature site web — Peintre applicateur — Jean Dupont');
cas('candidature : pas de bloc ENTREPRISE hors sous-traitant', !mailPeintre.texte.includes('ENTREPRISE'));
cas('candidature : nom du CV et consentement dans le corps', mailPeintre.texte.includes('Votre CV : CV-Jean-Dupont.pdf') && /conserve ma candidature.* : oui/.test(mailPeintre.texte));

const st = validerEnvoi(F.candidature, { ...BASE, poste: 'soustraitant', raison_sociale: 'Peinture SARL' });
cas('regle appliquee par le serveur : contrat = Sous-traitance', st.valeurs.contrat === 'Sous-traitance');
const mailSt = construireMail(F.candidature, st.valeurs);
cas('sous-traitant : objet avec raison sociale', mailSt.objet === 'Candidature sous-traitant agréé — Peinture SARL');
cas('sous-traitant : bloc ENTREPRISE present', mailSt.texte.includes('ENTREPRISE') && mailSt.texte.includes('Raison sociale : Peinture SARL'));
const stSansRs = construireMail(F.candidature, validerEnvoi(F.candidature, { ...BASE, poste: 'soustraitant' }).valeurs);
cas('sous-traitant sans raison sociale : prenom et nom', stSansRs.objet === 'Candidature sous-traitant agréé — Jean Dupont');
cas('CV renomme sans accents', nomPieceJointe(F.candidature.champs.find((c) => c.nom === 'cv'), F.candidature, { prenom: 'Hélène', nom: "D'Arc" }, 'pdf') === 'CV-Helene-D-Arc.pdf');
cas('faux PDF refuse', validerEnvoi(F.candidature, BASE, { cv: { ...PDF, octets: new Uint8Array([0x50, 0x41]) } }).erreur === 'fichier-refuse');
cas('CV de 6 Mo refuse', validerEnvoi(F.candidature, BASE, { cv: { ...PDF, size: 6 * 1024 * 1024 } }).erreur === 'fichier-refuse');
cas('changement de destinataire montre avant publication', (() => {
  const l = comparerDestinataires({ devis: 'secretariat@b.fr' }, { devis: 'secretairat@b.fr', candidature: 'info@b.fr' });
  return l.length === 2 && l.some((x) => x.includes('secretariat@b.fr -> secretairat@b.fr')) && l.some((x) => x.includes('(adresse par defaut) -> info@b.fr'));
})());
cas('destinataires inchanges : rien a montrer', comparerDestinataires({ devis: 'a@b.fr' }, { devis: 'a@b.fr' }).length === 0);
cas('champ inconnu refuse', validerEnvoi(F.devis, { formulaire: 'devis', nom: 'T', telephone: '0102030405', email: 'a@b.fr', pirate: 'x' }).champ === 'pirate');
cas('champ d\'un bloc ferme ignore', !('raison_sociale' in validerEnvoi(F.candidature, { ...BASE, raison_sociale: 'X' }).valeurs));

if (rates > 0) {
  console.log(`\nROUGE - ${rates} cas des formulaires non conformes.`);
  process.exit(1);
}
console.log('\nVERT - formulaires : mails construits comme decrits, envois non conformes refuses.');
