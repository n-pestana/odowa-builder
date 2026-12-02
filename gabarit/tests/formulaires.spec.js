// Formulaires configurables du noyau, sur la page d'essai de l'usine (tests/fixtures/).
// Sans cette page (sites des clients), ces tests sont sans objet.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const PAGE = '/essai-formulaires/';
const presente = existsSync(fileURLToPath(new URL('../dist/essai-formulaires/index.html', import.meta.url)));
test.beforeEach(() => test.skip(!presente, 'page d\'essai des formulaires absente : tests sans objet'));

const PDF = { name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') };
const envoyer = (request, champs) => request.post('/api/contact', { multipart: champs });
const DEVIS = { formulaire: 'devis', nom: 'Test', telephone: '01 00 00 00 00', email: 'test@example.com' };

test('la page présélectionne le besoin et adapte le titre', async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.locator('#f-devis-besoin')).toHaveValue('graffiti');
  await expect(page.locator('[data-formulaire-titre="devis"]')).toHaveText('Effacer un graffiti ?');
});

test('une adresse #devis-cool présélectionne le besoin, le titre et le sous-titre', async ({ page }) => {
  await page.goto(`${PAGE}#devis-cool`);
  await expect(page.locator('#f-devis-besoin')).toHaveValue('cool');
  await expect(page.locator('[data-formulaire-titre="devis"]')).toHaveText('Rafraîchir votre bâtiment par le toit ?');
  await expect(page.locator('[data-formulaire-sous-titre="devis"]')).toHaveText('Étude de votre toiture, essai sur zone témoin.');
});

test('le bloc sous-traitant apparaît avec le poste, et le contrat suit', async ({ page }) => {
  await page.goto(PAGE);
  const bloc = page.locator('#formulaire-candidature fieldset');
  await expect(bloc).toBeHidden();
  await page.locator('#f-candidature-poste').selectOption('soustraitant');
  await expect(bloc).toBeVisible();
  await expect(page.locator('#f-candidature-contrat')).toHaveValue('Sous-traitance');
  await page.locator('#f-candidature-poste').selectOption('peintre');
  await expect(bloc).toBeHidden();
});

test('une demande de devis s\'envoie et confirme sur place', async ({ page }) => {
  await page.goto(PAGE);
  await page.locator('#f-devis-nom').fill('Test automatique');
  await page.locator('#f-devis-telephone').fill('01 00 00 00 00');
  await page.locator('#f-devis-email').fill('test@example.com');
  await page.locator('#formulaire-devis button[type=submit]').click();
  await expect(page.locator('#message-devis')).toHaveAttribute('data-etat', 'succes');
  await expect(page.locator('#message-devis')).toHaveText(/demande de devis est bien partie/);
});

test('une candidature avec CV s\'envoie', async ({ page }) => {
  await page.goto(`${PAGE}#candidature-peintre`);
  await expect(page.locator('#f-candidature-poste')).toHaveValue('peintre');
  await page.locator('#f-candidature-prenom').fill('Jean');
  await page.locator('#f-candidature-nom').fill('Dupont');
  await page.locator('#f-candidature-email').fill('jean@example.com');
  await page.locator('#f-candidature-presentation').fill('Peintre depuis dix ans.');
  await page.locator('#f-candidature-cv').setInputFiles(PDF);
  await page.locator('#f-candidature-consentement').check();
  await page.locator('#formulaire-candidature button[type=submit]').click();
  await expect(page.locator('#message-candidature')).toHaveAttribute('data-etat', 'succes');
});

test('un CV trop lourd est arrêté par la page, sans envoi', async ({ page }) => {
  let envois = 0;
  await page.route('**/api/contact', (route) => { envois += 1; return route.continue(); });
  await page.goto(`${PAGE}#candidature-peintre`);
  await page.locator('#f-candidature-cv').setInputFiles({ name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(6 * 1024 * 1024) });
  await page.locator('#f-candidature-prenom').fill('Jean');
  await page.locator('#f-candidature-nom').fill('Dupont');
  await page.locator('#f-candidature-email').fill('jean@example.com');
  await page.locator('#f-candidature-presentation').fill('Peintre depuis dix ans.');
  await page.locator('#f-candidature-consentement').check();
  await page.locator('#formulaire-candidature button[type=submit]').click();
  await expect(page.locator('#message-candidature')).toHaveText(/dépasse 5 Mo/);
  expect(envois).toBe(0);
});

// --- Le serveur, directement : il ne fait confiance qu'a la description ---
test('serveur : un envoi conforme est accepté', async ({ request }) => {
  const r = await envoyer(request, { ...DEVIS, besoin: 'cool', code_postal: '60300' });
  expect(r.status()).toBe(200);
});

for (const [nom, champs, erreur, champ] of [
  ['champ inconnu', { ...DEVIS, pirate: 'x' }, 'champs-invalides', 'pirate'],
  ['champ obligatoire manquant', { ...DEVIS, telephone: '' }, 'champs-invalides', 'telephone'],
  ['choix hors liste', { ...DEVIS, besoin: 'inexistant' }, 'champs-invalides', 'besoin'],
  ['texte trop long', { ...DEVIS, code_postal: '12345678901' }, 'champs-invalides', 'code_postal'],
  ['formulaire inconnu', { ...DEVIS, formulaire: 'inexistant' }, 'formulaire-inconnu', undefined],
  ['faux PDF', { formulaire: 'candidature', poste: 'peintre', prenom: 'J', nom: 'D', email: 'j@example.com', presentation: 'x', consentement: 'on', cv: { name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.from('pas un pdf') } }, 'fichier-refuse', 'cv'],
  ['extension refusée', { formulaire: 'candidature', poste: 'peintre', prenom: 'J', nom: 'D', email: 'j@example.com', presentation: 'x', consentement: 'on', cv: { name: 'cv.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('%PDF-1.4') } }, 'fichier-refuse', 'cv'],
  ['consentement absent', { formulaire: 'candidature', poste: 'peintre', prenom: 'J', nom: 'D', email: 'j@example.com', presentation: 'x' }, 'champs-invalides', 'consentement'],
]) {
  test(`serveur : ${nom} -> refusé`, async ({ request }) => {
    const r = await envoyer(request, champs);
    expect(r.status()).toBe(422);
    const corps = await r.json();
    expect(corps.erreur).toBe(erreur);
    if (champ) expect(corps.champ).toBe(champ);
  });
}

test('serveur : les champs d\'un bloc fermé sont ignorés, pas refusés', async ({ request }) => {
  const r = await envoyer(request, { formulaire: 'candidature', poste: 'peintre', prenom: 'J', nom: 'D', email: 'j@example.com', presentation: 'x', consentement: 'on', raison_sociale: 'Ignorée' });
  expect(r.status()).toBe(200);
});
