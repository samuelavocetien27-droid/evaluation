# Tests dans un vrai navigateur (Chromium, format téléphone Android). Base neuve requise.
import os, sys, time, subprocess
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:3100'
SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp/cjle-captures'
os.makedirs(SHOTS, exist_ok=True)
def sql(q):
    return subprocess.check_output(['psql', '-h', '127.0.0.1', '-p', '5499', '-U', 'postgres', '-d', 'cjle', '-tAc', q], text=True).strip()
results = []
def check(name, ok):
    results.append(ok); print(('  OK    ' if ok else '  ÉCHEC ') + name)
errors = []

with sync_playwright() as p:
    b = p.chromium.launch()
    adm = b.new_context(viewport={'width': 1280, 'height': 850})
    a = adm.new_page(); a.on('pageerror', lambda e: errors.append(str(e)))
    a.goto(BASE + '/formateur')
    a.get_by_label('Clé d’installation').fill(os.environ['SETUP_KEY'])
    a.get_by_label('Identifiant').fill('samuel')
    a.get_by_label('Mot de passe').fill('MotDePasse123')
    a.get_by_role('button', name='Créer le compte').click()
    a.get_by_text('Apprenants prévus').wait_for()
    a.get_by_role('button', name='Questions').click()
    a.get_by_role('button', name='Publier').wait_for()
    a.on('dialog', lambda d: d.accept())
    a.get_by_role('button', name='Publier').click()
    a.get_by_text('Évaluation publiée.').wait_for()
    check('formateur : configuration et publication par l’interface', sql('select count(*) from exams') == '1')
    codes = sql('select code from codes order by id').split('\n')

    def student(i, nom):
        ctx = b.new_context(**p.devices['Pixel 7'])
        pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(BASE)
        pg.get_by_label('Nom', exact=True).fill(nom)
        pg.get_by_label('Prénom').fill('Aïcha')
        pg.get_by_label('Code d’accès personnel').fill(codes[i])
        if i == 0: pg.screenshot(path=SHOTS + '/1-accueil.png')
        pg.get_by_role('button', name='Se connecter').click()
        pg.get_by_role('checkbox').check()
        pg.get_by_role('button', name='Commencer').click()
        pg.get_by_role('timer').wait_for()
        return ctx, pg
    def status(i, wait=None):
        q = f"select a.status from attempts a join codes c on c.id=a.code_id where c.code='{codes[i]}'"
        for _ in range(40):
            s = sql(q)
            if wait is None or s == wait: return s
            time.sleep(0.25)
        return s

    # Parcours normal
    ctx, s = student(0, 'Adjovi')
    check('une seule question affichée', s.locator('.intitule').count() == 1)
    check('aucun défilement horizontal sur téléphone', s.evaluate('document.documentElement.scrollWidth <= innerWidth'))
    s.locator('.choix label').first.click()
    s.get_by_text('Réponses enregistrées').wait_for()
    s.screenshot(path=SHOTS + '/2-question.png')
    s.get_by_role('button', name='SUIVANT').click()
    s.get_by_role('button', name='PRÉCÉDENT').click()
    check('retour à la question précédente avec réponse conservée', s.locator('.choix input:checked').count() == 1)
    # coupure réseau
    ctx.set_offline(True)
    s.get_by_role('button', name='SUIVANT').click()
    s.locator('.choix label').nth(1).click()
    s.get_by_text('Connexion perdue').wait_for()
    check('coupure réseau : pas d’abandon', status(0) == 'en_cours')
    ctx.set_offline(False)
    s.get_by_text('Réponses enregistrées').wait_for(timeout=15000)
    check('retour du réseau : réponses synchronisées', sql(f"select count(*) from answers x join attempts a on a.id=x.attempt_id join codes c on c.id=a.code_id where c.code='{codes[0]}'") == '2')
    # bouton retour
    s.go_back()
    s.get_by_text('Quitter l’évaluation ?').wait_for()
    s.get_by_role('button', name='Rester').click()
    check('bouton retour : confirmation, la session continue', status(0) == 'en_cours')
    for _ in range(30):
        if s.get_by_role('button', name='TERMINER ET SOUMETTRE').count(): break
        s.get_by_role('button', name='SUIVANT').click()
    s.locator('textarea').fill('clavier')
    s.get_by_role('button', name='TERMINER ET SOUMETTRE').click()
    s.get_by_text('non répondue(s)').wait_for()
    s.screenshot(path=SHOTS + '/3-confirmation.png')
    s.get_by_role('button', name='Soumettre', exact=True).click()
    s.get_by_text('CORRIGÉ DE L’ÉVALUATION').wait_for()
    s.screenshot(path=SHOTS + '/4-resultat.png')
    check('soumission normale et page de résultats', status(0) == 'soumis_normal')

    # Actualisation (la confirmation du navigateur est acceptée)
    ctx, s = student(1, 'Bio'); s.on('dialog', lambda d: d.accept())
    s.locator('.choix label').first.click()
    s.reload()
    check('actualisation de la page : abandon', status(1, 'soumis_abandon') == 'soumis_abandon')
    s.get_by_text('CORRIGÉ DE L’ÉVALUATION').wait_for()
    check('après actualisation : résultats, pas de reprise', s.get_by_role('timer').count() == 0)

    # Fermeture de l'onglet
    ctx, s = student(2, 'Codjo')
    s.locator('.choix label').first.click()
    s.close(run_before_unload=False)
    time.sleep(1)
    st = status(2)
    if st != 'soumis_abandon':  # signal non transmis : constaté à la réouverture
        s2 = ctx.new_page(); s2.goto(BASE); st = status(2, 'soumis_abandon')
    check('fermeture de l’onglet : abandon', st == 'soumis_abandon')

    # Navigation vers une autre page
    ctx, s = student(3, 'Dansou'); s.on('dialog', lambda d: d.accept())
    s.goto('about:blank')
    check('navigation vers une autre page : abandon', status(3, 'soumis_abandon') == 'soumis_abandon')

    # Visibilité simulée (le navigateur de test ne sait pas changer d'application)
    hide = """(v) => { Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>v});
              document.dispatchEvent(new Event('visibilitychange')); }"""
    ctx, s = student(4, 'Ezin')
    s.evaluate(hide, 'hidden'); time.sleep(1); s.evaluate(hide, 'visible')
    s.get_by_text('Attention : ne quittez pas').wait_for()
    check('sortie brève (1 s) : avertissement seulement', status(4) == 'en_cours')
    s.evaluate(hide, 'hidden'); time.sleep(6.5); s.evaluate(hide, 'visible')
    check('sortie de plus de 5 s (simulée) : abandon', status(4, 'soumis_abandon') == 'soumis_abandon')

    # Fin du temps pendant que l'apprenant est sur la page
    ctx, s = student(5, 'Fagla')
    sql(f"update attempts set deadline = now() + interval '8 seconds' where code_id=(select id from codes where code='{codes[5]}')")
    s.locator('.choix label').first.click()   # le chrono se recale sur l'heure du serveur
    s.wait_for_function("document.querySelector('.chrono.rouge')", timeout=20000)
    s.get_by_text('CORRIGÉ DE L’ÉVALUATION').wait_for(timeout=30000)
    check('fin du temps : chrono rouge et soumission automatique', status(5) == 'soumis_temps')

    ctx, s = student(6, 'Gandaho')
    a.get_by_role('button', name='Tableau de bord').click()
    a.wait_for_timeout(7000)
    a.screenshot(path=SHOTS + '/5-tableau-de-bord.png')
    a.get_by_role('button', name='Suivi et résultats').click()
    a.locator('.badge.soumis_normal').first.wait_for()
    a.screenshot(path=SHOTS + '/6-suivi.png')
    for tab in ['Codes', 'Questions', 'Réclamations', 'Historique', 'Paramètres']:
        a.get_by_role('button', name=tab).click(); a.wait_for_timeout(500)
    a.get_by_role('button', name='Suivi et résultats').click()
    a.get_by_role('button', name='Voir').first.click()
    a.get_by_text('Historique de cette copie').wait_for()
    check('formateur : tous les onglets et une copie s’ouvrent', True)
    check('aucune erreur JavaScript', not errors)
    if errors: print(errors)
    b.close()
print(f'\n{sum(results)} réussis, {len(results) - sum(results)} échoués')
sys.exit(0 if all(results) else 1)
