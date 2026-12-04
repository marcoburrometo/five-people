# Guida generica per il deploy automatizzato

Questa guida descrive il workflow come modello per un'installazione propria.
Non documenta lo stato o l'infrastruttura di un ambiente ospitato dal progetto
e non autorizza deploy, accesso pubblico o pagamenti.

## Configurazione per un proprio ambiente

`pnpm deploy` richiede accesso amministrativo al progetto cloud configurato.
Prima di eseguirlo, verifica target, costi, servizio esistente, identità IAM,
regole Firestore, backup e procedure di rollback. Il deploy modifica risorse
reali e può lasciare API e web su versioni diverse se una fase fallisce.

Configura in `.env.local` o nell'ambiente, senza committare valori privati:

- `GCP_PROJECT_ID`: progetto Google Cloud di destinazione.
- `GCP_REGION`: regione Cloud Run; predefinita `europe-west1`.
- `GCP_SERVICE_NAME`: servizio Cloud Run; predefinito `five-people-api`.
- `LIVE_WEB_ORIGIN`: origine HTTPS esatta della tua web app.
- `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_API_KEY`,
  `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` e `NEXT_PUBLIC_FIREBASE_APP_ID`:
  configurazione Firebase pubblica del medesimo progetto.
- `PUBLIC_LEGAL_OPERATOR_NAME` e `PUBLIC_LEGAL_CONTACT_EMAIL`: contatti
  deliberatamente pubblici richiesti dalla pagina legale.
- `GCP_BUILD_LOGS_BUCKET`: bucket Cloud Storage, richiesto solo se abiliti
  `DEPLOY_USE_DEDICATED_BUILD_ACCOUNT=true`.

Non inserire credenziali Gemini, Stripe o service-account nei valori `VITE_*`
o `NEXT_PUBLIC_*`. Usa Secret Manager e accessi IAM minimi per i segreti
server-side. Le chiavi Firebase web sono identificatori pubblici, ma vanno
limitate con le regole e restrizioni appropriate.

La preflight verifica il target Firebase/GCP, il servizio Cloud Run,
l'origine HTTPS e le impostazioni runtime attese. Mantieni i controlli:
non aggiungere bypass per deployare quando il target non corrisponde.

## CI con GitHub Actions

Il job `deploy` in `.github/workflows/ci.yml` è subordinato ai controlli CI,
ai push su `main` e alla variabile `DEPLOY_AUTOMATION_ENABLED=true`. La
configurazione GitHub deve fornire le variabili `GCP_PROJECT_ID`,
`GCP_BUILD_LOGS_BUCKET`, `GCP_WORKLOAD_IDENTITY_PROVIDER`,
`GCP_DEPLOY_SERVICE_ACCOUNT`, `LIVE_WEB_ORIGIN` e le variabili Firebase e
contatto descritte sopra. `GCP_REGION` e `GCP_SERVICE_NAME` sono facoltative.

Prima di attivare il job:

1. Configura Workload Identity Federation limitando l'identità a repository,
   owner, branch, evento e workflow attesi. Non usare chiavi JSON permanenti.
2. Concedi solo i permessi strettamente necessari e verifica `actAs`,
   Cloud Build, Artifact Registry, Cloud Run, Firebase Hosting e accesso ai
   log. Non dare al deployer accesso diretto ai dati Firestore o ai segreti
   runtime.
3. Rivedi chi può modificare `main`, il workflow e le variabili GitHub.
   Le protezioni disponibili dipendono dal piano GitHub e dalla configurazione
   del repository.
4. Verifica build, autenticazione, CORS, WebSocket, Hosting, recupero dopo
   crash, backup e rollback in un ambiente isolato prima di abilitare i deploy.

Il workflow usa credenziali OIDC a breve durata, serializza i deploy e salta
un commit che non è più la punta di `main`. I deploy API e Hosting non sono
atomici; un errore può lasciare versioni disallineate. Un deploy già avviato
può proseguire anche se il gate viene disattivato. Non lanciare deploy manuali
in parallelo a una release automatica.

## Stripe e dati

Il supporto tecnico ai pagamenti non costituisce approvazione commerciale,
legale o fiscale. Mantieni le vendite disattivate finché l'operatore non abbia
verificato in modo indipendente requisiti legali, fiscali, di sicurezza,
segreti, webhook e recupero dei pagamenti. Segui il
[runbook wallet](STRIPE_LIVE_WALLET.md); usa test mode ed emulatori per i test.

Pubblica solo codice e documentazione che hai il diritto di distribuire.
Non caricare credenziali, log, dati utenti, memorie private o checkpoint reali.
Prima di un rilascio, completa la verifica di licenze e provenienza descritta
nei [third-party notices](../THIRD_PARTY_NOTICES.md).
