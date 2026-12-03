# Piano: deploy automatico su main

## Stato e obiettivo

Il workflow e predisposto nel repository ma **non e attivo** senza la variabile
repository `DEPLOY_AUTOMATION_ENABLED=true`. L'identita di build dedicata e
stata creata e ha binding IAM mirati. Anche deployer e federation sono stati
creati, ma al deployer non sono ancora stati concessi ruoli di deploy;
la configurazione GitHub richiede ancora verifica.
Nessun deploy automatico e stato eseguito.
Il primo push su `main` dopo l'attivazione, se supera CI, pubblica realmente.

Pubblicare automaticamente API Cloud Run e web Firebase Hosting dopo ogni push
su `main`, solo se tutti i controlli CI passano, senza approvazione manuale
per ogni release. Configurazione runtime, Secret Manager, IAM pubblico,
Stripe e le regole Firestore rimangono invariati. Se il wallet live e abilitato,
lo script pubblica anche gli indici Firestore prima dell'API.

## Situazione attuale

- [CI](../.github/workflows/ci.yml) esegue lint, typecheck, test, test con
  emulatori e build per push e pull request.
- [Script deploy](../scripts/deploy.mjs), esposto come `pnpm deploy`, controlla
  il servizio esistente, esegue i controlli, costruisce il web con configurazione
  pubblica, invia il sorgente a Cloud Build, aggiorna Cloud Run, verifica HTTP e
  CORS e pubblica Hosting. Con wallet live pubblica anche gli indici Firestore.
- Progetto `five-people-ai`, regione `europe-west1`, servizio `five-people-api`.
  L'identita runtime deve restare separata da quella del futuro deploy.
- L'automazione usa `five-people-build`, separato dall'account Compute predefinito.
  Il deploy manuale conserva l'identita predefinita salvo opt-in esplicito.
- [.gitignore](../.gitignore) e [.gcloudignore](../.gcloudignore) escludono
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
- Concedere `actAs` solo sull'identita di build dedicata e verificare il suo
  accesso ad Artifact Registry, sorgente e log. Non concedere `actAs`
  sull'account Compute predefinito, che ha il ruolo Editor sul progetto.
- Non concedere al deployer accesso diretto ai valori Gemini o ai dati
  Firestore. Distribuire codice con l'identita runtime resta comunque un
  privilegio di produzione.
- Su GitHub Free per repository privati, environment e branch protection
  non sono disponibili: usare variabili repository e limitare l'accesso in
  scrittura a persone fidate. Chi puo fare push su `main` puo modificare
  workflow e controlli, anche aggirandoli. CI e federazione non sostituiscono
  review e protezione obbligatorie. Il proprietario ha accettato questo rischio.
- Fornire come variabili repository GitHub il provider WIF, il service account
  deployer e:
  - `NEXT_PUBLIC_FIREBASE_PROJECT_ID`
  - `NEXT_PUBLIC_FIREBASE_API_KEY`
  - `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`
  - `NEXT_PUBLIC_FIREBASE_APP_ID`
  - `PUBLIC_LEGAL_OPERATOR_NAME` e `PUBLIC_LEGAL_CONTACT_EMAIL`
  - facoltativa: `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID`
- Impostare solo dopo la verifica la variabile **repository**
  `DEPLOY_AUTOMATION_ENABLED=true`. Se assente, il job viene saltato.
- Non caricare `.env.local`, credenziali JSON permanenti o chiavi Gemini in
  GitHub.

La creazione di risorse IAM e un'azione amministrativa esplicita, separata dalla
modifica del codice. La pipeline non riconfigura identita runtime, binding
Secret Manager o accesso pubblico dell'API.

#### Runbook amministrativo

Lasciare l'interruttore spento durante tutta la configurazione. Verificare chi
ha accesso in scrittura al repository e usare pull request e review per
procedura, sapendo che il piano gratuito non le impone. Non configurare un
environment `production`: non e disponibile per repository privati nel piano
GitHub Free. Una volta attivato il gate, ogni push idoneo pubblica.

Un amministratore puo eseguire i seguenti comandi **una sola volta**, dopo aver
verificato progetto, repository, ID e assenza di risorse omonime. `gh` richiede
accesso in lettura al repository; `gcloud` richiede privilegi amministrativi.
Non eseguire la parte di creazione se si riutilizza un pool esistente: prima
verificarne tutti i provider e la policy. Un pool dedicato evita che un altro
provider possa soddisfare il binding al service account.

```sh
PROJECT_ID=five-people-ai
REPO=marcoburrometo/five-people
REPO_ID="$(gh api "repos/$REPO" --jq .id)"
OWNER_ID="$(gh api "repos/$REPO" --jq .owner.id)"
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
gcloud services list --enabled --project="$PROJECT_ID"
gcloud iam workload-identity-pools list --location=global --project="$PROJECT_ID"
gcloud builds list --project="$PROJECT_ID" --limit=5
```

Ispezionare una build recente con `gcloud builds describe BUILD_ID
--project=five-people-ai` e annotare service account e bucket sorgenti/log.
Verificare anche la configurazione Cloud Build attuale: il default puo essere
cambiato. Controllare le policy IAM di progetto, bucket, Artifact Registry,
servizio Cloud Run e service account effettivi prima di aggiungere binding.

L'account `five-people-build@five-people-ai.iam.gserviceaccount.com` e stato
creato con `roles/storage.objectViewer` sul bucket sorgente
`gs://five-people-ai_cloudbuild`, `roles/storage.objectUser` sul bucket log
`gs://822223880106-global-cloudbuild-logs`, `roles/artifactregistry.writer`
sul repository `five-people` in `europe-west1` e `roles/logging.logWriter` sul
progetto. Entrambi i bucket sono in `US`; valutare la localizzazione dei dati.
Il bucket log e nel progetto e non ha retention policy. La sufficienza dei
permessi e la compatibilita di `--pack` con il bucket esplicito non sono ancora
state verificate con una build reale. Il ruolo objectUser consente anche
modifica e cancellazione degli oggetti nel bucket log. Verificare le policy
correnti prima di procedere.

Con ID verificati e pool dedicato nuovi, questi comandi creano l'identita e la
federation; **modificano IAM** e non pubblicano il servizio. Nel progetto
attuale queste risorse sono gia state create: verificare e riutilizzare quelle
esistenti, senza ripetere i comandi di creazione.

```sh
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com cloudresourcemanager.googleapis.com --project="$PROJECT_ID"
gcloud iam service-accounts create five-people-deployer --project="$PROJECT_ID"
gcloud iam workload-identity-pools create five-people-github --location=global --project="$PROJECT_ID"
gcloud iam workload-identity-pools providers create-oidc production \
  --project="$PROJECT_ID" --location=global --workload-identity-pool=five-people-github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.repository_owner_id=assertion.repository_owner_id,attribute.ref=assertion.ref,attribute.event_name=assertion.event_name,attribute.workflow_ref=assertion.workflow_ref" \
  --attribute-condition="assertion.repository_id == '$REPO_ID' && assertion.repository_owner_id == '$OWNER_ID' && assertion.ref == 'refs/heads/main' && assertion.event_name == 'push' && assertion.workflow_ref == 'marcoburrometo/five-people/.github/workflows/ci.yml@refs/heads/main' && assertion.sub == 'repo:marcoburrometo@$OWNER_ID/five-people@$REPO_ID:ref:refs/heads/main'"
gcloud iam service-accounts add-iam-policy-binding "five-people-deployer@$PROJECT_ID.iam.gserviceaccount.com" \
  --project="$PROJECT_ID" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/five-people-github/attribute.repository_id/$REPO_ID"
gcloud iam workload-identity-pools providers describe production \
  --project="$PROJECT_ID" --location=global --workload-identity-pool=five-people-github --format='value(name)'
```

Controllare che gli ID restituiti siano numerici e che la condizione risultante
corrisponda al repository effettivo. Il binding limita il repository; la
condizione del provider limita anche owner, branch, evento, workflow e subject.
La policy di tutti gli altri provider nello stesso pool conta.
Le modifiche WIF/IAM possono richiedere alcuni minuti per propagarsi.

Il provider creato e
`projects/822223880106/locations/global/workloadIdentityPools/five-people-github/providers/production`;
il deployer e `five-people-deployer@five-people-ai.iam.gserviceaccount.com`.
Il binding e la condizione del provider sono stati verificati. Il subject
previsto include gli ID immutabili, secondo il formato GitHub per repository
creati dopo il 15 luglio 2026; questo repository e stato creato il 2 dicembre
2026. Un'eventuale personalizzazione del subject richiede una nuova revisione.
Il token effettivo e l'autenticazione da un runner non sono ancora stati
verificati. Vedere [formato OIDC GitHub](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims).

Prima di concedere la creazione di build, risolvere un rischio aggiuntivo:
la policy effettiva `cloudbuild.useBuildServiceAccount` e applicata e
l'account Cloud Build legacy ha `roles/cloudbuild.builds.builder` sul progetto,
compreso accesso ampio agli oggetti Storage. Anche
`cloudbuild.disableCreateDefaultServiceAccount` e applicata, quindi l'effettiva
disponibilita dell'account legacy va verificata per questo progetto. Il 4
dicembre 2026 la verifica ha rilevato che il progetto non ha un'organizzazione,
e stato creato dopo il cambiamento Cloud Build del 2024 e usa Compute come
default sia in `global` sia in `europe-west1`. La prima build elencata ha usato
Compute. Non risultano override di policy a livello progetto ne eventi di
modifica delle policy nei log consultati dalla creazione; l'assenza di eventi
non dimostra la configurazione storica. Un tentativo senza sorgente di
specificare esplicitamente l'account legacy e stato rifiutato con
`INVALID_ARGUMENT`, prima di creare una build:
Cloud Build richiede un account user-managed o il campo omesso. Questo verifica
solo il percorso esplicito, non prova tutte le possibili invocazioni ne le
policy storiche al momento della prima build.

Un ulteriore test con un service account temporaneo dotato solo di
`roles/cloudbuild.builds.editor`, senza `actAs` su Compute, ha ricevuto
`PERMISSION_DENIED` tentando una build senza service account esplicito;
il tentativo con account legacy esplicito e stato rifiutato con
`INVALID_ARGUMENT`. Entrambe le richieste sono state rifiutate prima di
creare una build. I binding temporanei e l'account di prova sono stati rimossi.
L'inventario dei trigger nelle 44 regioni Cloud Build supportate, incluso
`global`, non ha rilevato trigger. Questi risultati non dimostrano che non
si possano creare trigger legacy in futuro, ne sostituiscono una restrizione
esplicita della policy.

Il tentativo di disabilitare `cloudbuild.useBuildServiceAccount` sul progetto
e stato rifiutato per mancanza di `orgpolicy.policy.set`; la policy e
rimasta invariata. Anche l'assegnazione temporanea di
`roles/orgpolicy.policyAdmin` a livello progetto e stata rifiutata: Google
indica che il ruolo puo essere concesso solo a livello organizzazione e il
progetto attualmente non ha un'organizzazione. Non e stato aggiunto alcun
ruolo. Occorre scegliere una soluzione diversa prima di procedere; non
trasferire il progetto ne modificare altre identita senza una decisione
separata. Lasciare applicata `cloudbuild.useComputeServiceAccount` per
preservare il default Compute.

Google avverte che `cloudbuild.builds.create` puo consentire di eseguire build
come l'account legacy quando disponibile. Specificare l'account dedicato nello
script, da solo, non limita un chiamante che invia altre richieste. Valutare
l'impatto su build e trigger esistenti prima di modificare policy o ruoli; non
concedere tale permesso finche il confine non e verificato. Vedere
[ruoli Cloud Build](https://cloud.google.com/build/docs/iam-roles-permissions)
e [policy degli account predefiniti](https://cloud.google.com/build/docs/cloud-build-service-account-updates).

Assegnare al deployer solo i permessi confermati dall'inventario:

- Cloud Run Developer sul servizio, Service Account User sull'identita runtime
  e Artifact Registry Reader sul repository dell'immagine, come da
  [documentazione Cloud Run](https://cloud.google.com/run/docs/deploying#required-roles).
- Creazione e lettura delle build, accesso al bucket sorgenti e ai log, e
  `actAs` sull'account di build dedicato. Verificare anche gli accessi di tale
  identita a sorgenti, log e Artifact Registry; non concedere `actAs` su Compute.
- Permessi Firebase Hosting e, quando il wallet live e abilitato,
  gestione degli indici (`roles/datastore.indexAdmin`, che puo anche cancellare
  definizioni). Non concedere accesso ai documenti Firestore o ai valori dei
  secret. Le policy effettive e i permessi aggiuntivi richiesti dalla Firebase
  CLI dipendono dal progetto: verificarli prima di abilitare la pipeline.
  Firebase documenta anche `roles/serviceusage.apiKeysViewer` per il deploy
  CLI: include la lettura dei valori delle API key del progetto, comprese
  eventuali chiavi future. Valutare questo accesso prima di concederlo;
  non equivale a un accesso limitato alla sola configurazione web pubblica.
  Vedere [ruoli Firebase Hosting](https://firebase.google.com/docs/projects/iam/roles-predefined-product#hosting).

Non assegnare Owner/Editor ne creare chiavi JSON. Il set di binding del
deployer non e ancora stato verificato: fermarsi se inventario o permessi non
sono chiari, senza ampliare ruoli alla cieca.

In GitHub impostare `GCP_WORKLOAD_IDENTITY_PROVIDER` al nome completo
`projects/.../locations/global/workloadIdentityPools/.../providers/...`,
`GCP_DEPLOY_SERVICE_ACCOUNT` all'email del deployer e le altre variabili
elencate sopra come variabili del repository. La API key Firebase web e
pubblica; chiavi Gemini e Stripe restano esclusivamente in Secret Manager.

Dopo la verifica IAM e la revisione del rischio, abilitare
`DEPLOY_AUTOMATION_ENABLED=true` e fare un push su `main`. Verificare nei log
il job completo, compreso
il rinnovo delle credenziali OIDC durante operazioni lunghe e l'uso di ADC da
parte della Firebase CLI. L'action avverte che il token OIDC GitHub e
di breve durata: non considerare verificato il rinnovo senza una run reale.
Controllare Cloud Build, revisione Cloud Run, indici, HTTP/CORS, WebSocket e
Hosting nel browser. Questa prima run modifica produzione e puo generare costi.

Per disattivare nuovi deploy, rimuovere o impostare a `false` la variabile
repository; un job gia partito puo continuare. In caso di failure dopo Cloud
Run, verificare l'eventuale disallineamento API/Hosting e ripristinare
manualmente una versione compatibile con procedure approvate; non rilanciare
alla cieca e non eseguire deploy manuali contemporaneamente al job.

### 2. Workflow

Il job `deploy` nello stesso workflow CI:

- `needs: checks`.
- Condizione evento `push` e ref `refs/heads/main`.
- Checkout del commit preciso che ha superato i controlli.
- Runner Linux con Node 22, pnpm e Java 21; installazione frozen lockfile.
- Permessi `contents: read` e `id-token: write` soltanto nel job di deploy.
- Autenticazione OIDC tramite `google-github-actions/auth` con impersonation
  del service account e setup di gcloud. Fissare e verificare le revisioni
  delle action al momento dell'implementazione.
- Riutilizzare `pnpm deploy` senza introdurre un secondo percorso di release.
  Il job imposta `DEPLOY_USE_DEDICATED_BUILD_ACCOUNT=true` per selezionare
  account e bucket log espliciti. In locale la variabile puo essere impostata
  per lo stesso opt-in, altrimenti il comportamento manuale rimane invariato.
  Nella prima versione i controlli dello script vengono rieseguiti: costo
  ridondante, ma preserva il comando locale senza flag di bypass.
- Gruppo di concurrency unico per la produzione, `cancel-in-progress: false`:
  mai due job di deploy simultanei e mai interrompere volontariamente un
  rollout in corso per un push successivo.
- Nessun filtro per percorsi: anche modifiche web possono avere dipendenze
  condivise.
- Fallimenti visibili nei log Actions. Hosting non viene pubblicato se il
  controllo API fallisce.
- Prima dell'autenticazione controlla via API GitHub che il commit sia ancora
  la punta di `main`; in caso contrario non pubblica una versione superata.
  Un nuovo push puo comunque arrivare dopo questo controllo e durante il deploy.

GitHub concurrency puo sostituire run ancora in attesa: serializza i deploy,
ma non garantisce una release per ogni commit. Se la CI dell'ultimo commit
fallisce, un commit precedente gia superato viene saltato; serve correggere
`main` prima del prossimo deploy.

### 3. Esclusione credenziali e documentazione

- Aggiunti `gha-creds-*.json` a [.gitignore](../.gitignore) e
  [.gcloudignore](../.gcloudignore).
- Verificare l'elenco dei file da caricare con un file fittizio non sensibile.
- Aggiornato [ADR 0027](adr/0027-production-deployment.md) prima di implementare
  il workflow: deploy automatico, confini di fiducia e limiti del rollout.
- Aggiornato [README](../README.md) con variabili richieste, configurazione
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
