# Piano: deploy automatico su main

## Stato e obiettivo

Piano da implementare in seguito. Questo documento non attiva alcun deploy.

Pubblicare automaticamente API Cloud Run e web Firebase Hosting dopo ogni push
su `main`, solo se tutti i controlli CI passano, senza approvazione manuale
per ogni release. Configurazione runtime, Secret Manager, IAM pubblico,
Firestore e Stripe rimangono invariati durante il deploy.

## Situazione attuale

- [CI](../.github/workflows/ci.yml) esegue lint, typecheck, test, test con
  emulatori e build per push e pull request.
- [Script deploy](../scripts/deploy.mjs), esposto come `pnpm deploy`, controlla
  il servizio esistente, esegue i controlli, costruisce il web con configurazione
  pubblica, invia il sorgente a Cloud Build, aggiorna Cloud Run, verifica HTTP e
  CORS, quindi pubblica soltanto Hosting.
- Progetto `five-people-ai`, regione `europe-west1`, servizio `five-people-api`.
  L'identita runtime deve restare separata da quella del futuro deploy.
- Durante la ricognizione non risultavano pool Workload Identity Federation.
  L'ultima Cloud Build consultata usava il service account Compute predefinito,
  con bucket distinti per sorgente e log. Verificare nuovamente prima del setup.
- [.gcloudignore](../.gcloudignore) esclude `.env`, ma non esclude ancora
  esplicitamente i file `gha-creds-*.json` creati dall'action Google.

## Attivita previste

### 1. Configurazione iniziale Google Cloud e GitHub

Preparare comandi espliciti da eseguire una sola volta:

- Verificare o abilitare le API necessarie per federation e impersonation.
- Creare un service account dedicato al deploy, distinto da quello runtime.
- Creare pool e provider OIDC GitHub e autorizzare l'impersonation con
  `roles/iam.workloadIdentityUser`.
- Limitare la fiducia a ID numerici verificati di repository e owner,
  `refs/heads/main`, evento `push` e workflow previsto. Non autorizzare PR,
  fork o altri repository.
- Assegnare soltanto i permessi necessari per inviare e consultare build,
  caricare sorgente, leggere log di build, aggiornare il servizio esistente,
  usare l'identita runtime e pubblicare Firebase Hosting.
- Verificare separatamente `actAs` sull'identita effettiva di Cloud Build e i
  suoi accessi ad Artifact Registry, sorgente e log. Definire i binding esatti
  dopo l'inventario IAM, senza assegnare Owner/Editor e senza ampliare i
  permessi runtime. Non cambiare l'identita di build come effetto collaterale.
- Non concedere al deployer accesso diretto ai valori Gemini o ai dati
  Firestore. Distribuire codice con l'identita runtime resta comunque un
  privilegio di produzione.
- Configurare environment GitHub `production`, consentito solo da `main`,
  senza reviewer obbligatori. Proteggere `main` con review e CI obbligatoria.
- Fornire come variabili GitHub il provider WIF, il service account deployer e:
  - `NEXT_PUBLIC_FIREBASE_PROJECT_ID`
  - `NEXT_PUBLIC_FIREBASE_API_KEY`
  - `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`
  - `NEXT_PUBLIC_FIREBASE_APP_ID`
- Non caricare `.env.local`, credenziali JSON permanenti o chiavi Gemini in
  GitHub.

La creazione di risorse IAM e un'azione amministrativa esplicita, separata dalla
modifica del codice. La pipeline non riconfigura identita runtime, binding
Secret Manager o accesso pubblico dell'API.

### 2. Workflow

Aggiungere un job `deploy` allo stesso workflow CI:

- `needs: checks`.
- Condizione evento `push` e ref `refs/heads/main`.
- Checkout del commit preciso che ha superato i controlli.
- Runner Linux con Node 22, pnpm e Java 21; installazione frozen lockfile.
- Permessi `contents: read` e `id-token: write` soltanto nel job di deploy.
- Autenticazione OIDC tramite `google-github-actions/auth` con impersonation
  del service account e setup di gcloud. Fissare e verificare le revisioni
  delle action al momento dell'implementazione.
- Riutilizzare `pnpm deploy` senza introdurre un secondo percorso di release.
  Nella prima versione i controlli dello script vengono rieseguiti: costo
  ridondante, ma preserva il comando locale senza flag di bypass.
- Gruppo di concurrency unico per la produzione, `cancel-in-progress: false`:
  mai due job di deploy simultanei e mai interrompere volontariamente un
  rollout in corso per un push successivo.
- Nessun filtro per percorsi: anche modifiche web possono avere dipendenze
  condivise.
- Fallimenti visibili nei log Actions. Hosting non viene pubblicato se il
  controllo API fallisce.

GitHub concurrency puo sostituire run ancora in attesa: viene garantita la
serializzazione e la pubblicazione dell'ultima versione idonea, non una release
per ciascun commit intermedio quando i push arrivano ravvicinati.

### 3. Esclusione credenziali e documentazione

- Aggiungere `gha-creds-*.json` a [.gitignore](../.gitignore) e
  [.gcloudignore](../.gcloudignore).
- Verificare l'elenco dei file da caricare con un file fittizio non sensibile.
- Aggiornare [ADR 0027](adr/0027-production-deployment.md) prima di implementare
  il workflow: deploy automatico, confini di fiducia e limiti del rollout.
- Aggiornare [README](../README.md) con variabili richieste, configurazione
  iniziale, funzionamento automatico e recovery operativo.
- Nessuna modifica al rendering o alle funzionalita prodotto.

### 4. Verifica e attivazione

- Eseguire lint e test mirati dello script deploy; validare sintassi e struttura
  del workflow con strumenti disponibili.
- Verificare che PR e push non-main non possano attivare il job o ottenere
  credenziali production, e che il deploy dipenda dal successo dei controlli.
- Verificare che le credenziali generate non entrino nel sorgente inviato o
  negli artefatti, senza eseguire upload per verificarlo.
- Dopo il setup amministrativo, verificare dal runner reale OIDC, IAM, accesso
  Cloud Build e autenticazione ADC della Firebase CLI.
- Il primo push su main con workflow attivo pubblichera realmente. Verificare
  esito Actions, revisione Cloud Run, API e sito. Non dichiarare verificato il
  percorso cloud basandosi soltanto sui test locali.

## Ordine e dipendenze

1. Documentare decisione e setup IAM/WIF/GitHub.
2. Escludere le credenziali temporanee dagli upload.
3. Implementare il job deploy dopo CI, dopo i punti 1 e 2.
4. Validare workflow, regressioni ed esclusioni dopo il punto 3.
5. Configurare identita e variabili e verificare la prima release reale dopo
   il punto 4.

## Limiti mantenuti

- API e Hosting non sono pubblicati atomicamente: una failure puo lasciare
  soltanto l'API aggiornata. Nessun rollback automatico improvvisato.
- Revisioni Cloud Run possono sovrapporsi e interrompere spettatori nonostante
  il singolo job CI. Il fencing resta necessario.
- Non vengono risolti crash recovery, moderazione globale, budget garantiti o
  garanzie di disponibilita.
- I deploy manuali locali non partecipano alla concurrency GitHub: non
  eseguirli mentre la pipeline sta pubblicando.
