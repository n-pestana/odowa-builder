// Tests dans un vrai navigateur, sur ordinateur et sur téléphone.
// Ils complètent "npm run check" : ici on vérifie ce qu'un visiteur voit et peut faire.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const lister = (dossier) =>
  readdirSync(dossier, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? lister(join(dossier, e.name)) : [join(dossier, e.name)]));
const pages = existsSync(DIST)
  ? lister(DIST)
      .filter((f) => f.endsWith('.html') && !f.endsWith('404.html'))
      .map((f) => '/' + relative(DIST, f).split(sep).join('/').replace(/index\.html$/, ''))
      .sort()
  : [];

// Page qui porte le formulaire du noyau (<Formulaire />), ou aucune : on ne suppose pas qu'elle s'appelle /contact/.
const FORMULAIRE =
  pages.find((p) => readFileSync(join(DIST, p.slice(1), 'index.html'), 'utf8').includes('id="formulaire-contact"')) ?? null;
const avecFormulaire = () => test.skip(FORMULAIRE === null, 'aucune page ne porte <Formulaire /> : tests du formulaire sans objet');

test('le site a été construit', () => {
  expect(pages.length, 'aucune page dans dist/ : lancer "npm run build" avant les tests').toBeGreaterThan(0);
});

for (const page of pages) {
  test(`la page ${page} s'affiche correctement`, async ({ page: onglet }, infos) => {
    const erreurs = [];
    onglet.on('pageerror', (e) => erreurs.push(e.message));
    onglet.on('console', (m) => m.type() === 'error' && erreurs.push(m.text()));

    const reponse = await onglet.goto(page);
    expect(reponse?.status(), `code HTTP de ${page}`).toBe(200);
    await expect(onglet.locator('h1')).toBeVisible();
    await expect(onglet.locator('header nav')).toBeVisible();

    const debordement = await onglet.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(debordement, `${page} dépasse en largeur de ${debordement}px`).toBeLessThanOrEqual(1);
    expect(erreurs, `erreurs JavaScript sur ${page}`).toEqual([]);

    // "Mesurer ET regarder" : la capture est conservée par la CI pour un contrôle visuel.
    const nom = page === '/' ? 'accueil' : page.replaceAll('/', '_');
    await onglet.screenshot({ path: `test-results/captures/${infos.project.name}-${nom}.png`, fullPage: true });
  });
}

// Mobile d'abord : sur telephone, chaque lien du menu doit etre dans l'ecran, tout de suite
// ou apres un bouton de menu. Un menu qui deborde ou disparait sur telephone est refuse.
test('sur téléphone, tout le menu est accessible', async ({ page: onglet }, infos) => {
  test.skip(infos.project.name !== 'telephone', 'test propre au téléphone');
  await onglet.goto('/');
  const liens = onglet.locator('header nav a');
  expect(await liens.count(), 'aucun lien dans le menu').toBeGreaterThan(0);
  const horsEcran = () =>
    liens.evaluateAll((elements) =>
      elements
        .filter((a) => {
          const r = a.getBoundingClientRect();
          const style = getComputedStyle(a);
          return r.width === 0 || r.height === 0 || style.visibility === 'hidden' || r.left < 0 || r.right > window.innerWidth + 1;
        })
        .map((a) => a.textContent.trim()),
    );
  let manquants = await horsEcran();
  if (manquants.length > 0) {
    const bouton = onglet.locator('header summary, header button, header [aria-expanded]').first();
    expect(await bouton.count(), `sur téléphone, liens du menu hors de l'écran (${manquants.join(', ')}) et aucun bouton de menu`).toBeGreaterThan(0);
    await bouton.click();
    manquants = await horsEcran();
    expect(manquants, 'après le bouton de menu, des liens restent hors de l\'écran').toEqual([]);
  }
});

// --- Recherche d'agence du noyau (<RechercheAgence />) : seulement si une page la porte ---
const RECHERCHE = pages.find((p) => readFileSync(join(DIST, p.slice(1), 'index.html'), 'utf8').includes('class="recherche-agence"')) ?? null;
const avecRecherche = () => test.skip(RECHERCHE === null, 'aucune page ne porte <RechercheAgence /> : tests sans objet');
// Un code postal valide pour un departement : "60" -> "60000", "2A" -> "20000", "2B" -> "20200", "971" -> "97100".
const codePostal = (dep) => (dep === '2A' ? '20000' : dep === '2B' ? '20200' : dep.length === 3 ? `${dep}00` : `${dep}000`);
const agencesDeLaPage = async (onglet) =>
  JSON.parse((await onglet.locator('form.recherche-agence').first().getAttribute('data-agences')) ?? '[]').filter((a) => a.d.length > 0);

test('recherche d\'agence : un code postal mène à l\'agence du département', async ({ page: onglet }) => {
  avecRecherche();
  await onglet.goto(RECHERCHE);
  const [agence] = await agencesDeLaPage(onglet);
  expect(agence, 'aucune agence avec des départements').toBeTruthy();
  await onglet.locator('form.recherche-agence input').first().fill(codePostal(agence.d[0]));
  await onglet.locator('form.recherche-agence button').first().click();
  await onglet.waitForURL((url) => url.pathname === agence.l);
});

test('recherche d\'agence : le nom de la ville de l\'agence y mène aussi', async ({ page: onglet }) => {
  avecRecherche();
  await onglet.goto(RECHERCHE);
  const [agence] = await agencesDeLaPage(onglet);
  await onglet.locator('form.recherche-agence input').first().fill(agence.v.toUpperCase());
  await onglet.locator('form.recherche-agence button').first().click();
  await onglet.waitForURL((url) => url.pathname === agence.l);
});

test('recherche d\'agence : un secteur non couvert affiche un message, sans quitter la page', async ({ page: onglet }) => {
  avecRecherche();
  await onglet.goto(RECHERCHE);
  await onglet.locator('form.recherche-agence input').first().fill('00000');
  await onglet.locator('form.recherche-agence button').first().click();
  await expect(onglet.locator('.recherche-agence__message').first()).toHaveText(/Aucune agence/);
  expect(new URL(onglet.url()).pathname).toBe(RECHERCHE);
});

test('recherche d\'agence : sans JavaScript, le formulaire mène à la liste des agences', async ({ browser }) => {
  avecRecherche();
  const contexte = await browser.newContext({ javaScriptEnabled: false });
  const onglet = await contexte.newPage();
  await onglet.goto(test.info().project.use.baseURL + RECHERCHE);
  const liste = await onglet.locator('form.recherche-agence').first().getAttribute('data-liste');
  await onglet.locator('form.recherche-agence input').first().fill('60000');
  await onglet.locator('form.recherche-agence button').first().click();
  await onglet.waitForURL((url) => url.pathname === liste);
  await contexte.close();
});

test('le menu mène à des pages qui existent', async ({ page: onglet }) => {
  await onglet.goto('/');
  const liens = await onglet.locator('header nav a').evaluateAll((elements) => elements.map((a) => a.getAttribute('href')));
  expect(liens.length).toBeGreaterThan(0);
  for (const lien of liens) {
    const reponse = await onglet.goto(lien);
    expect(reponse?.status(), `lien du menu ${lien}`).toBe(200);
    await expect(onglet.locator('h1')).toBeVisible();
  }
});

test('une adresse inconnue affiche la page 404', async ({ page: onglet }) => {
  const reponse = await onglet.goto('/cette-page-n-existe-pas/');
  expect(reponse?.status()).toBe(404);
  await expect(onglet.locator('h1')).toHaveText(/introuvable/i);
});

test('le formulaire de contact s\'envoie et confirme au visiteur', async ({ page: onglet }) => {
  avecFormulaire();
  await onglet.goto(FORMULAIRE);
  await onglet.getByLabel('Votre nom').fill('Test automatique');
  await onglet.getByLabel('Votre e-mail').fill('test-automatique@example.com');
  await onglet.getByLabel('Votre message').fill('Ceci est un test automatique du formulaire.');
  await onglet.getByRole('button', { name: 'Envoyer' }).click();
  const message = onglet.locator('#message-formulaire');
  await expect(message).toBeVisible();
  await expect(message).toHaveAttribute('data-etat', 'succes');
});

test('le formulaire refuse un envoi invalide', async ({ request }) => {
  const reponse = await request.post('/api/contact', { multipart: { nom: 'Test', email: 'pas-un-email', message: 'Bonjour à tous' } });
  expect(reponse.status()).toBe(422);
  expect((await reponse.json()).ok).toBe(false);
});

test('un message trop court est bloqué par la page, sans envoi', async ({ page: onglet }) => {
  let envois = 0;
  await onglet.route('**/api/contact', (route) => { envois += 1; return route.continue(); });
  avecFormulaire();
  await onglet.goto(FORMULAIRE);
  await onglet.getByLabel('Votre nom').fill('Test automatique');
  await onglet.getByLabel('Votre e-mail').fill('test-automatique@example.com');
  await onglet.getByLabel('Votre message').fill('test');
  await onglet.getByRole('button', { name: 'Envoyer' }).click();
  expect(await onglet.getByLabel('Votre message').evaluate((champ) => champ.validity.valid)).toBe(false);
  await expect(onglet.locator('#message-formulaire')).toBeHidden();
  expect(envois).toBe(0);
});

for (const [code, erreur, attendu] of [
  [422, 'champs-invalides', /Vérifiez le formulaire/],
  [403, 'captcha', /anti-robot/],
]) {
  test(`un refus corrigeable (${erreur}) explique quoi corriger`, async ({ page: onglet }) => {
    await onglet.route('**/api/contact', (route) => route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify({ ok: false, erreur }) }));
    avecFormulaire();
  await onglet.goto(FORMULAIRE);
    await onglet.getByLabel('Votre nom').fill('Test automatique');
    await onglet.getByLabel('Votre e-mail').fill('test-automatique@example.com');
    await onglet.getByLabel('Votre message').fill('Ceci est un test automatique du formulaire.');
    await onglet.getByRole('button', { name: 'Envoyer' }).click();
    const message = onglet.locator('#message-formulaire');
    await expect(message).toHaveAttribute('data-etat', 'erreur');
    await expect(message).toHaveText(attendu);
    await expect(message).not.toHaveText(/plus tard/);
  });
}

test('le formulaire affiche une erreur quand l\'envoi échoue', async ({ page: onglet }) => {
  await onglet.route('**/api/contact', (route) => route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false}' }));
  avecFormulaire();
  await onglet.goto(FORMULAIRE);
  await onglet.getByLabel('Votre nom').fill('Test automatique');
  await onglet.getByLabel('Votre e-mail').fill('test-automatique@example.com');
  await onglet.getByLabel('Votre message').fill('Ceci est un test automatique du formulaire.');
  await onglet.getByRole('button', { name: 'Envoyer' }).click();
  await expect(onglet.locator('#message-formulaire')).toHaveAttribute('data-etat', 'erreur');
  await expect(onglet.locator('#message-formulaire')).toHaveText(/plus tard/);
});
