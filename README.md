# PenPal and Etta

A private research workspace for creating a project, discovering records from OpenAlex and Crossref, saving sources, and inserting a verified reference into a literature-review draft. The workflow uses the approved PenPal mark, Lucide outline icons, a desktop Etta panel, and mobile bottom sheets.

## Run locally

1. Use Node.js 22.13 or newer and run `npm ci`.
2. Copy `.env.example` to `.env.local`. Set `APP_URL` to the app origin and configure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` from a dedicated development project. The secret key is server-only.
3. Apply the committed migrations in `supabase/migrations` to that development project. Follow the [email sign-in setup](#email-sign-in-setup) for the code flow.
4. Set `OPENALEX_API_KEY` for sustained discovery traffic and `CROSSREF_MAILTO` for the Crossref polite pool.
5. Run `npm run dev` and open http://localhost:3000.

The first three migration filenames use the versions recorded in the original PenPal Supabase project. The SQL is identical. A development database that previously recorded `20261127215105`, `20261202203142`, or `20261203004501` needs its migration history reconciled to `20261127223611`, `20261203011304`, or `20261203011312`, respectively, before applying new migrations. Compare the installed SQL and repair only the matching history entries. For a disposable development database, you can start from an empty database and apply the canonical sequence.

Discover sends search terms to OpenAlex and can also include Crossref with a per-query opt-in. It keeps results from the provider that responded if the other fails. Exact DOI matches appear as one result with both records available for review. Crossref search returns bibliographic metadata, and the abstract filter searches OpenAlex. Saving a result checks DOI, title, first author, and publication year using the provider records. A metadata match and source access are shown independently of claim support. Projects can use APA 7 or Harvard (Cite Them Right, 12th ed.). The citation picker inserts source IDs, and changing style updates citation and bibliography text while preserving their links. Citation style and draft changes use the same version check.

For new verifications, PenPal compares author names in publication order across the available OpenAlex names and the Crossref reference. Initials can match full given names. A conflicting name keeps the source available for review and prevents verified insertion. Missing author entries and titles without letters or digits leave the record unresolved. For journal articles with no page range, APA and PenPal’s Harvard formatter display the Crossref article number when available.

**Add by DOI** accepts a DOI or a DOI.org link in Literature. It resolves the exact identifier through OpenAlex and Crossref and reuses the saved source ID when the DOI already exists in the project. Crossref-only records are saved as metadata and require corroboration before appearing in the verified citation picker.

**Add manually** saves bibliographic details for a work without a DOI. The title is required. Identical entries in the same project reuse the same source ID. Manual entries appear in the source library, citation picker, and draft references with a **User supplied** label.

Saving a new source checks its title, first author's surname, and year against saved sources in that project. Possible duplicates open a comparison. Open the existing source to leave the library as it is, or choose **Keep separate** to save the incoming record with its own ID. The database rechecks candidates before writing so concurrent saves can trigger another comparison.

Open a saved source and choose **Attach text** to paste an excerpt or full text, or upload a UTF-8 `.txt` file. PenPal checks the original UTF-8 file contents with the upload scanner before storing normalized text and indexing passages. It retains no separate file copy for these attachments. If scanning is unconfigured the file option is disabled. If scanning fails the file is rejected. Pasted excerpts and existing saved text remain usable. Each entry records its locator, origin, and the researcher's rights attestation. The text is private to the project and can be removed from the source detail. Bibliographic verification and claim support are tracked independently.

The **Evidence** tab ranks keyword matches in text attached to the current project. Results show the exact passage, its source, and its locator. Each result opens the same passage in source detail. Search runs inside Postgres, and removing an attachment removes its indexed passages.

When an OpenAI key is configured, **Synthesis by theme** groups verbatim excerpts from up to 12 of the current search results. It samples across sources before using additional passages from a source. Each excerpt links back to its saved location. Follow-up questions describe areas to investigate within the reviewed evidence. Synthesis shares the model allowance with meaning searches and matrix suggestions.

In **Write**, save a draft, select a statement in a paragraph with a citation, and choose **Check claim**. Assess the statement against an attached passage or the cited source's available abstract. Metadata-only sources are recorded as **Not assessed**. Each assessment records the draft revision, claim location, evidence access, rationale, and model when used. **Saved claim checks** shows earlier revisions and lets a researcher add a correction alongside Etta's assessment.

New projects start with an editable chapter outline for their pathway and study mode. Doctoral projects offer monograph and article-based structures, while research papers offer IMRaD, qualitative, and theoretical structures. In **Write**, use the chapter outline to navigate, rename, reorder, and add chapters or subsections. Moving a chapter also moves its text, citations, and subsections. **Save draft** saves text and outline together. Existing unstructured drafts open under Literature review or Background with their original text and citation IDs.

**Write** autosaves after a short pause and shows its save state beside the draft controls. Unsaved edits are recovered in the same browser tab when session storage is available. Reconnection retries a pending save, and a conflicting edit stays available to copy while the saved manuscript remains current. **Revision history** compares saved versions and restores an earlier manuscript and citation style as a new revision. History starts with the current saved draft when the feature first runs for an existing project.

**Import manuscript** accepts DOCX, text-based PDF, and UTF-8 TXT up to 3 MB. The project retains the original file for download. Review the extracted text and map each section to an existing chapter or a new one. Applying the mapping appends the selected content as a new revision, with a link to the original in revision history. Scanned pages and extraction limits are marked for review. Imported citations remain plain text until linked to saved sources.

Use **Insert table** in **Write** to add a caption and editable cells after the current block. Tables are saved in revision history and flow through DOCX and PDF exports. DOCX import keeps simple tables in order with the surrounding paragraphs and retains a styled caption immediately above a table. Merged cells become rectangular and nested table text stays in its containing cell. The import preview flags these layout changes and keeps the original file available.

Open **Research profile** from the project overview to record the topic, research problem, questions, objectives, methods, population, variables, key terms, document rules, hypotheses where applicable, and the current data stage. Canonical changes create a profile revision. Relevant changes flag manuscript sections, citations and claims, or the analysis plan for review. Marking an area reviewed closes that flag for the version you examined. The project’s working title supplies the starting topic. Data stage stays **Unknown** until you record it.

Use **Manage project** in **Your projects** to rename, duplicate, archive, or move a project to Trash. Archived projects remain openable from **Archived**. Restore items from **Trash** to open them. A duplicate is a private copy of the saved draft, source library, evidence, and research profile with its own revision history.

Open **Search** inside a project to find words or phrases in the saved manuscript, source titles and metadata, source abstracts, or project notes. Results open the matching section, source, or note. **Project notes** lets you write and edit private notes with optional links to a section and a saved source. Duplicating a project also copies its notes.

In **Write**, select text in one saved paragraph and choose **Ask Etta to edit**. Choose clarity, academic tone, or paraphrasing, then confirm what to send. Etta stages the suggestion for review. Apply it as proposed, edit it first, or reject it. Reopen a staged edit with **Review saved suggestions**. Accepted edits create a revision with the Etta contribution recorded. A changed draft or research profile requires a new suggestion.

In Etta’s **Write** panel, **Check research alignment** compares labelled draft entries such as `Objective 1:` and `Key term:` with the saved research profile. It also flags selected tense patterns in methods and results for review. Each finding opens its saved paragraph. The check runs without sending manuscript text to a model.

**Prepare manuscript** assembles a title, abstract, conclusion, or defence review copy from the saved research profile and the findings you approve. Abstracts and conclusions require at least one approved finding from a study with collected or analysed data. Review copies retain formatted citation text and link to the saved findings and cited sources. Copy the text after reviewing it.

In **Methods**, compare four research designs and link every objective to its research question, any relevant hypothesis or variable, a method, evidence, and planned analysis. Save a draft while deciding, then confirm the plan after resolving the flagged mappings. Plan history records each revision, confirmation time, and the research profile revision it used.

Record your sampling frame, selection and eligibility criteria in **Methods**. For a simple random sample used to estimate one population proportion, the optional calculator shows the inputs, formula, completed-response target, and invitation estimate. You can add operational definitions and draft instruments with supporting sources and notes. PenPal labels instrument drafts as unvalidated until you record a source and explain its validation evidence.

The **Ethics and permissions** checklist in Methods records consent, confidentiality, safeguards for sensitive populations, institutional approval and permissions, and data handling. Enter the approval status reported by your institution and record study limitations before sharing the plan. Attach an optional redacted decision or permission letter (PDF, DOCX, or UTF-8 text up to 3 MB). Supporting files stay in the private project archive as originals. Saved plans keep the file reference and researcher-recorded status for that revision.

In **Methods**, draft an interview guide and build a coding framework by reviewing suggested codes or creating your own. Record definitions, application rules, and proposed themes. Add exact quotations from text or de-identified transcripts attached in Literature. A saved plan references the original passage and selected character range. Removing the source text makes its quotation unavailable in earlier plans. Record the databases, exact expressions, search dates, eligibility criteria, and screening procedure in the versioned literature search protocol.

In **Data**, import UTF-8 comma-separated CSV or an Excel `.xlsx` worksheet with headers in the first row. Each file can be up to 3 MB with up to 10,000 rows, 80 columns, and 200,000 cells. Open the data dictionary to inspect inferred types, missing values, and examples of invalid cells. Excel formula cells are flagged for review and the original workbook remains available for download. Rename or exclude columns, change a type, enter missing-value codes, or trim text. Preview changes before saving a cleaning revision. Restore earlier settings as a new revision while preserving the original file and history.

The analysis worker in `workers/analysis` reads a fixed JSON job containing selected columns from a saved dataset revision. It implements descriptive statistics, frequencies, chi-square independence, Welch/paired/one-sample t-tests, Pearson correlation, and simple linear regression. It returns rows used, exclusions, assumptions, cautions, metrics, and chart or table data. The manifest records exact input, script, and result hashes, parameters, and package versions.

Build the verification target with `docker build --target verify workers/analysis`. Build the runtime image with `docker build --tag penpal-analysis workers/analysis`, then run `sh workers/analysis/run-container.sh penpal-analysis < job.json`. The worker expects an isolated network namespace, accepts input through standard input, and uses a read-only container with CPU, memory, process, and wall-clock limits. CI checks the reference results and container startup behavior.

In **Data**, open a saved dataset or cleaning revision and choose a procedure. Runs report complete, missing, and invalid records, along with assumptions, warnings, results, and a downloadable manifest. Rerunning saved settings creates a new run against the same revision.

Etta’s explanation uses the saved run’s outputs and draws association conclusions for correlation and regression. Download the cleaned CSV for a saved revision or the reproducibility package for a saved run. The package contains the exact input, hash-checked Python script, dependency lock, cleaned data, dictionary, results, tables, and report. Archive each released runner and its dependency lock when shipping a new version so earlier runs can still export matching artifacts.

For a hosted preview, apply the analysis run migration and provision the worker image on a Linux Docker host. On a systemd host, install the release checkout at `/opt/penpal/current` and use [penpal-analysis-gateway.service](workers/analysis/penpal-analysis-gateway.service). Create the dedicated `penpal-analysis` service account with access to the host's approved Docker daemon. Store `PENPAL_ANALYSIS_IMAGE` (the immutable digest or local image ID) and `PENPAL_ANALYSIS_WORKER_TOKEN` in the root-owned `/etc/penpal/analysis-gateway.env` file with mode `0600`. Include `DOCKER_HOST` if the daemon uses a different socket. The unit checks that the image is already available and restarts the gateway after a process failure.

```sh
sudo install -m 0644 workers/analysis/penpal-analysis-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now penpal-analysis-gateway.service
```

Place the loopback gateway behind the [worker HTTPS proxy](#worker-https-proxy). Set the same URL-safe random token on PenPal and configure `PENPAL_ANALYSIS_WORKER_URL` and `PENPAL_ANALYSIS_RUNNER_SHA256` there. The runner hash must match the exact `runner.py` included in the image. When switching releases, update the image and matching hash together and run the HTTPS verification before using the worker with researcher data.

Runner 1.0.1 rescales numerical inputs during estimation and reports results in the original units. Deploy the new image and matching SHA-256 together. Recheck earlier Welch tests on extremely small values, tests with large common offsets, and near-perfect regressions as new runs before interpreting them. Existing results keep their original version and hash. The app uses `runner-1.0.0.py` only to reproduce downloads for that version.

Choose **Review manuscript** in Write to inspect findings for the latest saved draft. The review checks structure, certainty or causal wording, methods, existing claim assessments, limitations, cross-chapter statements, references, and matching text within the manuscript. Open a finding’s paragraph or source to inspect it. Save acknowledgements or resolutions against the checked revision. Critical findings stay visible until the review no longer detects them. Manuscript changes are made in Write.

**Export manuscript** previews a saved revision before downloading an editable DOCX or PDF. Export the current saved draft from **Write** or choose a past revision in **Revision history**. Both formats support A4 or US Letter with 1-inch margins, page numbers, heading levels, and references linked from citations. The same preview can include an author line, a researcher-written AI-use statement, and an evidence audit with cited source metadata and review findings. Export warnings can be downloaded separately. When a character is outside the embedded PDF fonts, the PDF shows its Unicode code point and the editable DOCX retains the text.

The export preview includes a downloadable readiness checklist for the selected revision. Draft DOCX remains available with open findings. Confirm the checklist to use the **Verified ready** label for this export after critical issues are corrected, major findings have a review decision, and the checks complete. If the saved evidence changes while the dialog is open, refresh before downloading.

Open **Review manuscript → Journal match** to search DOAJ, OpenAlex, and Crossref using the displayed topic keywords. PenPal uses the saved project title, topic, and abstract locally to refine topical relevance. Journal records distinguish sourced policies from examples of previously published work, show unavailable evidence, and include a checklist with current author-instruction links where available. The no-author-fees filter requires explicit no-APC and no-other-charges records. Journal discovery shares the daily discovery limit, and IJSDS relationship disclosure is added after ranking.

The gear menu opens **Plan and usage**. The pilot defaults to free access. An active, time-limited TRCA grant increases Etta’s model budget until its UTC expiry, when the free limits resume. The initial operational limits are 300,000 tokens per UTC day and 2,000,000 per UTC month on free access, and 600,000 per day and 5,000,000 per month for a TRCA cohort grant. These are pilot limits. Pilot participants have no checkout.

The account totals show reported tokens, active estimates, and estimates awaiting confirmation. All five model-assisted workflows reserve against the same account budget before provider access. Provider-reported usage replaces the estimate, including when a response cannot be used. Explicit request rejections release the estimate. An interrupted request with unconfirmed usage counts against the relevant UTC periods. The service records failed settlement attempts by reservation ID for reconciliation. Discovery retains its separate daily attempt limit.

The billing ledger accepts normalized events from a trusted server. The Paystack test adapter verifies the raw signature and binds the subscription to the signed-in tester, merchant and configured test price before calling `record_research_billing_event`. The ledger checks the currency and amount, distinguishes duplicate delivery from a conflicting replay, and applies paid periods, failures, cancellations, resumption, and cumulative verified refunds. A full refund removes that payment’s access. The quota check falls back to the active account grant or free access when paid coverage ends.

Accounts with billing records can open **Plan and usage → Billing** to see the paid-through date and download owner-scoped payment records. Account exports include the same billing summary. Hosted acceptance remains open. The benchmark permits only the initial ₦1,000 monthly test plan. The tester can stop renewal. Plan changes remain limited to the local simulation. Live payments remain disabled.

### Paystack test mode

Use a dedicated sandbox merchant and a disposable tester who has no TRCA invitation. New checkouts remain disabled by default. The server accepts matched loopback origins for local tests or a protected PenPal academic benchmark URL with its isolated Supabase project. Use the canonical browser origin as `APP_URL`. Configure only server variables. Do not commit secrets or log provider payloads.

| Server setting | Test value |
| --- | --- |
| `PENPAL_PAYSTACK_TEST_OWNER_ID` | Auth UUID of the designated synthetic test account |
| `PENPAL_PAYSTACK_TEST_INTEGRATION_ID` | Numeric integration ID of the isolated merchant |
| `PENPAL_PAYSTACK_TEST_PLAN` | Monthly NGN plan code from the test dashboard |
| `PENPAL_PAYSTACK_TEST_AMOUNT_KOBO` | `100000` kobo (₦1,000) for the initial monthly test plan, matching the dashboard |
| `PENPAL_PAYSTACK_TEST_SECRET` | Paystack test secret key beginning with `sk_test_` |
| `PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET` | Test signing secret including the `whsec_` prefix |
| `PENPAL_PAYSTACK_TEST_CHECKOUT` | Use a fresh random version 4 UUID for one supervised test purchase with pilot enrollment disabled. Unset to pause checkout |

On the isolated test environment, check the applied migrations before enabling the trial. The service-only function `read_research_provider_readiness()` reports separate database checks for `etta` and `checkout`. It checks the required routines and their helpers, schema access, service permissions for reservation and settlement, browser grants down to individual columns and the billing identity sequence for checkout. Both workflows read paid access to calculate usage limits or prevent duplicate checkout. Loss of that shared access pauses both. The app pauses the affected action if its check fails or the function is missing. Existing receipt downloads, webhook handling and renewal cancellation remain independent. A positive result covers the database prerequisites only. Confirm the merchant, rates, provider limits, alerts and webhook delivery separately. Configure delivery to `POST /api/billing/paystack`. A protected preview may prevent provider delivery. Confirm a route-specific ingress arrangement with the deployment owner before testing. Preserve protection for all other routes and keep preview bypass credentials out of URLs. The [Paystack webhook signature](https://paystack.com/docs/payments/webhooks/) needs the original body and a timestamp within five minutes. The legacy unsigned-time header alone is insufficient. Leave the receiver configured for refunds and renewals when pausing new checkouts.

A test purchase uses one merchant reference across tabs. Never reuse an account ID for this value. The server compares the submitted offer with the displayed rate, plan, checkout and last paid subscription. A service-only database function checks the binding again under the account lock. An unresolved checkout blocks replacement even after changing the checkout UUID. If a test is abandoned, pause and reconcile it in the sandbox. The draft has no automatic timeout or manual override to release an unpaid binding.

In **Billing → Stop automatic renewal**, confirm the request. PenPal looks up the single subscription matching the original synthetic customer and verifies the merchant, plan, price and test environment. Only the server handles the cancellation token. Check for the signed notification before treating the change as complete. The tester can still stop renewal while new checkout is disabled or after receiving a pilot invitation.

The benchmark pauses checkout for a different price even if the dashboard agrees. Existing receipts, refunds and renewal cancellation remain available. A replacement requires separate approval and a code change before hosted use. The loopback simulation exercises **Check eligibility and switch test plan** with a distinct monthly plan, price and fresh checkout UUID after paid coverage expires and the simulated provider confirms the old subscription has ended. Leave the original plan unchanged. Late deliveries use the original checkout's bound rate. A reversed transaction without a matching full refund stays on hold for reconciliation.

The designated account can select **Billing** in **Plan and usage**. Initialization uses [Paystack Checkout](https://paystack.com/docs/api/transaction/) with a synthetic customer address per checkout. Transaction verification and signed webhooks determine access. The return URL has no entitlement effect. Check renewal periods against [Paystack invoices](https://paystack.com/docs/payments/subscriptions/). Compare the tester’s cancellation request with the status in the test dashboard. Confirm [processed refunds](https://paystack.com/docs/api/refund/) agree with all pages of a transaction's refund history, including partial and reordered deliveries. Use test cards only. Confirm delivery, failed payments, duplicate handling, quota changes, receipt ownership, account export and retention with the sandbox before considering paid release.

For local simulation run `npm test`, `npm run build` and `node --test tests/paystack.integration.mjs`. The compiled test uses loopback Auth, a simulated database writer and intercepted provider calls. The billing suite also runs the migrations and exercises the checkout lock, receipts and quota enforcement in a disposable PostgreSQL database using PGlite.

Open **Plan and usage → Data and privacy** to prepare a ZIP for one project or your account. The archive contains versioned JSON records, including archived and trashed projects that are still stored, along with original manuscript imports and datasets. The manifest maps each file’s original name to its archive path and SHA-256 hash. Attached source text appears in the JSON. The interactive export rejects requests when the records or original files exceed 32 MiB. If a full account export exceeds that limit, prepare project exports individually.

In **Data and privacy**, choose a project and type **DELETE** to request permanent removal. The request is saved before processing starts. The receipt shows when the project and its dependent records have been removed from active storage. If processing is interrupted, use **Retry deletion** to continue the same request. Backup expiration follows the hosting provider’s retention schedule. Feedback saves the submitted message with the sender’s account. The account export includes project deletion receipts and feedback messages.

Set `PENPAL_ACCOUNT_DELETION_ENABLED=1` in an isolated preview to test **Request account deletion** with a test account. The researcher confirms with a fresh email code and the word **DELETE**. Keep the private receipt link to check status after sign-out or to resume an interrupted request. Completion removes the account identifier from the receipt. The receipt retains the request and completion dates and a hash of the private token. Validate the hosted email template, backup retention disclosure, and completion flow before enabling account deletion for pilot accounts.

Under **Document requirements**, upload a programme guide or journal instructions and cite the rule’s page or section. Apply the rule to the entire manuscript or an outline section. Saved profile revisions retain earlier wording and links to the original private files.

**Citation audit** shows unresolved citations, adjacent repeats, possible duplicate references, incomplete bibliography fields, and unused saved references. It links to the affected citation or source. Existing unresolved citations stay in the draft with warnings during subsequent saves. **Check DOI links** checks cited identifiers in the saved revision against the DOI resolver and saves definitive results. PenPal leaves publisher and other site links untested.

Saved sources show publication updates supplied by Crossref and retraction signals from OpenAlex, with the provider and check date. The source's **Check publication status** action refreshes available records. Related claim checks and the citation audit surface publication notices independently of the assessment and bibliographic verification. Sources without available provider data show **Retraction status unknown**.

The **Matrix** tab compares aims, context, methods, sample, findings, limitations, and relevance across saved sources. Researchers can record a detail, mark it as not reported, or leave it as not reviewed. A detail can link to an exact passage from that source. The matrix keeps the detail if the attachment is removed and clears its evidence link. Edits use a version check to protect concurrent work.

Writing edits use a two-step disclosure. The owner reviews the server-derived passage and any optional context before confirming a request. By default the model receives no profile details or cited titles. An abstract is independently optional. The server checks the draft revision and recomputes a SHA-256 fingerprint over the project, edit options, applicable profile revision and exact model input before dispatch. This detects changes between review and send. Authentication and project ownership are checked separately. Common email addresses are masked in optional context. Selections or evidence excerpts with those addresses require a different selection or redaction by the author to preserve exact quotes. This heuristic cannot anonymise research data. Provider agreements and retention settings still need review before pilot use.

Etta's model tasks are versioned in `lib/etta-policy.ts`. A request may run one permitted operation after project, consent and budget checks. Model output cannot call tools. The private `X-PenPal-Etta` response header carries the task, version, random trace ID, usage state, reported tokens and optional provider estimate. Match the trace to the `etta.run` log for duration and HTTP status. A model can report token use even when the answer fails validation. A missing receipt on a manual edit or cached replay means there was no new model attempt.

### Registration for a closed pilot

With `PENPAL_PILOT_ENABLED=1`, both the standard and pilot sign-in forms request codes for existing accounts only. This applies even if `PENPAL_REGISTRATION_MODE` is set to `open` or omitted. Set `PENPAL_REGISTRATION_MODE=existing-only` on the server to keep registration closed during a pilot pause. Outside an active pilot, a recognized `penpal-academic-benchmark` deployment defaults to `existing-only` when the mode is omitted. The server uses `VERCEL_URL` to identify that deployment. Other hosts default to `open`. Set `existing-only` explicitly if the deployment name is unavailable. A blank or invalid registration mode stops new requests and resends in either case. Researchers can still verify a code they already received.

Closed sign-in shows the same neutral code step for existing and unknown addresses. The pilot link returns to `/app/settings/pilot` after sign-in. The server checks the signed-in account for an invitation. Verify Supabase registration and rate limits separately before opening a closed pilot. These app settings leave the Auth service configuration unchanged.

### Authorizing Etta tasks and limiting provider spend

Apply the provider budget migration before enabling model calls. Set all three server variables only after provider, project, pricing and limits are approved. A key alone leaves all five tasks unavailable. The following two JSON values illustrate synthetic CI settings and have no pricing or spending authority.

- `OPENAI_API_KEY` must come from the isolated provider project. Never share a production key or put it in a client variable.
- `PENPAL_ETTA_PROVIDER_BUDGET` uses a stable, nonsecret project identifier shared by all instances, even after key rotation. Example for a disposable fixture is `{"project":"synthetic-review","tasks":["claim-check"],"monthlyUsd":2.5,"alertUsd":[0.5,2]}`. Only listed operations run. Valid tasks are `claim-check`, `writing-suggestion`, `matrix-extraction`, `synthesis` and `evidence-search`. Specify one to ten strictly increasing positive thresholds below the monthly limit.
- `PENPAL_ETTA_RATES_USD_PER_MILLION` maps each exact model to its approved USD prices per million tokens. A synthetic test table is `{"gpt-6.1-terra":{"input":2,"cachedInput":1,"output":5}}`. Embeddings use only `input`. All prices are positive except that cached input can be zero. Amounts accept up to six decimal places. Missing or malformed pricing disables the affected request.

For the academic benchmark, the server checks that the deployment identified by `VERCEL_URL` and the isolated Supabase project match. Either one alone leaves Etta unavailable. The budget must list only `claim-check` and allow at most US$20 per month. This ceiling applies to reservations under the configured project identifier. Before enabling a supervised synthetic claim, independently verify the provider project, the same budget identifier on every instance, the approved rates, provider-side limits and receipt of a test alert.

Before dispatch the app reserves the estimated token count at the highest configured rate, rounded up to whole millionths of a dollar. Account allowances and the shared project reservation are checked in one database transaction. Holds use the UTC month when reserved. Reconciled input, cached and output usage replaces the reservation. A known rejection costs zero. Unconfirmed requests and incomplete usage retain the hold. Account deletion removes account-linked usage while the project ledger keeps its independent hold. Threshold crossings emit `etta.alert` with metric `monthly_reserved_usd` once per project and month. Monitor `etta.provider.reconcile` for unconfirmed charges and overestimates of available funds. Configure and verify log delivery separately.

This is a pre-dispatch limit for requests through this application and database. It cannot control other clients, unexpected provider charges, incorrect prices or a call costing more than its reservation. Verify provider-side spend controls and reconcile actual bills independently. Keep the same project identifier and settings across instances. Before re-enabling calls after a restore, reconcile the project month and outstanding holds against the current ledger and provider. Never treat a stale aggregate as available budget.

### Service alerts

Apply the service alerts migration before setting the server variable `PENPAL_ETTA_ALERTS`. Leave it unset until the operator approves thresholds and log routing. Supply a JSON object containing either or both of `errorsPer15Minutes` (positive integer per service) and `dailyUsd` (positive number across model tasks). Use the same settings on all instances sharing a database. Changes within a window retain prior counts and do not rearm a triggered alert.

Model failures, degraded meaning searches, discovery provider failures, scanner outages and failed analysis execution are tracked separately in fixed UTC quarter hours. Local model limits, scan policy blocks and cancelled requests are excluded from failure counts. Reported model costs still count after a cancellation or invalid answer. Daily estimates reset at midnight UTC. The first unconfirmed or unpriced model use of the day warns that cost coverage is incomplete when spend monitoring is enabled.

Route `etta.alert` warnings to the operator. Check service health on errors and reconcile provider usage, rates and limits on spend or coverage warnings. Investigate `etta.monitor.configuration` and `etta.monitor.unavailable` errors for invalid settings, migration or database problems. Counters and random retry keys are service-only. Each accepted signal prunes up to 100 rows per table older than the previous UTC day. Reporting runs after the response and can be lost on timeout or termination, including after a threshold is marked. Keep quotas and provider caps in place independently of these estimates.

When `matrix-extraction` is configured, a matrix editor can ask Etta to suggest a verbatim excerpt from the selected source. Each request requires confirmation before sending up to 16 passages from that source to OpenAI. The server checks the returned quote against the actual passage. Researchers review and save the suggestion themselves. Suggestions and meaning searches share the per-account model allowance.

To enable **Include matches by meaning** in a development environment, authorize `evidence-search` with its exact embedding rate and apply the pgvector migration. Each opted-in search sends its query and up to 24 passages that still need embeddings to OpenAI. The project keeps those embeddings for later searches and deletes them with their passages. Keyword results remain available when meaning search fails or its allowance is reached. All five model tasks share 60 starts per account per UTC day, with 10 seconds between starts. Discover and DOI checks use a separate allowance. Plan and usage warns at 85% of each allowance. The writing preview computes the proposed reservation from the same serialized provider request and output limit as generation. The balance includes pending and unconfirmed reservations. Previewing consumes no attempt or tokens. A snapshot can change before dispatch, so the database still decides every reservation. If the balance lookup fails, the preview labels the balance unavailable. Failed reservation checks never dispatch a provider call.

## TRCA closed pilot

The [benchmark enrollment command](scripts/pilot-enrollment.md) checks the approved existing test account and invitation window without changing records by default. Run it only against the isolated benchmark.

On the approved pilot environment, provision each invitation in `research_pilot_enrollments` with the participant’s Auth user ID, the cohort `trca-january` or `trca-february`, and the agreed opening and closing timestamps. Keep entitlement grants separate. Enable `PENPAL_PILOT_ENABLED=1` to allow invited researchers to join through **Plan and usage → TRCA pilot** and rate Etta after a literature search returns results. An existing participant can withdraw after a pause or the cohort’s close. Their activity and rating are excluded from future reports, and account exports include their consent record.

Run `select public.summarize_research_pilot('trca-january');` from the authorised database console for one cohort or pass `null` for both. The server returns aggregate counts from existing saved actions.

| Measure | Counted activity |
| --- | --- |
| Seven-day activation | Eligible participants have a full seven observed days. An activated participant created one project, saved a source, and completed a literature search with results in that same project within seven days of consent. |
| Evidence use | Of projects with a literature search that returned results, count those with a saved source-text excerpt or attachment during the observation period. |
| Fourteen-day return | Eligible activated participants have a full fourteen observed days after activation. A return is a literature search with results, a saved source or source text, or a saved draft revision between 24 hours and fourteen days after activation. |
| Satisfaction | Count optional ratings and how many are four or five. One response per participant counts. |
| Usage | Report successful literature tasks and provider-reported token units separately. Use approved provider charges and workflow completion records to calculate cost per workflow during the pilot. |

The report reads activity from consent through the cohort close or report time, whichever comes first. Deleting an underlying record removes it from subsequent reports. Record the report time, cohort and denominators alongside the observed task results and retention approvals in the release evidence.

## File upload scanning

PenPal scans manuscript, guide, ethics, and dataset files before storing the original or extracting research content. A blocked file is declined. If the scanner is unavailable or its reply cannot be verified, PenPal asks the researcher to retry. Existing saved files remain available through their project.

On a Linux Docker host, load `PENPAL_UPLOAD_SCANNER_TOKEN` from the host’s secret store and run `docker compose -f workers/upload-scan/compose.yaml up -d --build --wait --wait-timeout 420`. The gateway publishes port 8091 on host loopback. ClamAV shares a Unix socket with the gateway, and FreshClam keeps the signatures in a persistent volume. Keep signature-update access available to the ClamAV container. Route `/v1/scan` to the gateway through the host’s HTTPS reverse proxy and use the same token in PenPal’s server configuration.

Run `node workers/upload-scan/gateway.mjs` on a PenPal-managed host with ClamAV. Set `PENPAL_CLAMD_SOCKET` to the local `clamd` socket and set `PENPAL_UPLOAD_SCANNER_TOKEN` to the same private token used by the app. The gateway listens on loopback port 8091 by default. Set `PENPAL_UPLOAD_SCANNER_PORT` to use a different port. Configure automatic ClamAV signature updates and set `StreamMaxLength` and `MaxFileSize` to at least 3 MiB. Enable `AlertExceedsMax` and `AlertEncrypted` so files that exceed scan limits or cannot be inspected are declined. [ClamAV stream protocol](https://docs.clamav.net/manual/Usage/ClamdProtocol.html#instream)

Set the app’s server-only `PENPAL_UPLOAD_SCANNER_URL` to the gateway’s `/v1/scan` endpoint through the [worker HTTPS proxy](#worker-https-proxy). The gateway accepts only authenticated binary requests. It returns the scanned file’s SHA-256 with the verdict so the app can match it to the file it submitted.

### Worker HTTPS proxy

On a host running both gateways, use a dedicated Nginx TLS virtual host. Install `workers/nginx-locations.conf` as `/etc/nginx/penpal-workers-locations.conf`. Define these upstreams and the virtual host inside the `http` context, using your certificate paths and worker hostname.

```nginx
upstream penpal_analysis { server 127.0.0.1:8090; }
upstream penpal_scanner { server 127.0.0.1:8091; }

server {
    listen 443 ssl;
    server_name workers.example.com;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    include /etc/nginx/penpal-workers-locations.conf;
}
```

The include streams requests and responses without proxy buffering and disables access logging on this virtual host. Only `/v1/run` and `/v1/scan` are routed. Check the configuration with `nginx -t` before reloading Nginx. Set the Vercel worker URLs to those exact HTTPS paths on the worker hostname. Verify a clean synthetic upload and an analysis run from the preview before using researcher data. CI exercises this same include with temporary certificates, a packaged scanner, and the isolated analysis runner. [Nginx proxy directives](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

Before enabling uploads and analysis in the benchmark, run `node workers/verify-hosted-workers.mjs` from a trusted shell with the benchmark's worker URLs, tokens, and expected runner SHA-256 loaded as environment variables. The check requires HTTPS and verifies both endpoints reject requests without a token. It checks that the scanner accepts a fixed text fixture, blocks an encrypted ZIP containing synthetic text, and returns the matching SHA-256 for both verdicts. The analysis check verifies both job manifests, the runner digest and complete row counts. It checks a mean of 2 from three rows and runs a two-sided Welch test on eight synthetic scores. The test checks group order, means, the difference, t statistic, degrees of freedom, p value, 95% confidence interval and small-sample warning. Follow the gateway checks with a signed-in benchmark upload, analysis run and download from the deployed app.

## Email sign-in setup

The server setting `PENPAL_EMAIL_CODE_LENGTH` must match **Email OTP length** in Supabase Auth. Existing deployments use six digits when the setting is absent or set to `6`. To use eight digits, coordinate a change to `8` across the Auth project and every app that shares it, including account deletion. Check that the email templates avoid promising a specific length. Keep the previous settings together for rollback.

An empty or unsupported value stops code requests and verification. Existing deletion receipts remain available. Test both sign-in and deletion confirmation with authorized test accounts after any change. Never shorten a code or pad one with zeroes.

For a dedicated benchmark project, enable email confirmation, use the benchmark origin as the Site URL and allow its exact `/auth/callback` address. Configure the dedicated SMTP sender before editing **Authentication → Emails**. Use the following code-only templates for both types of email.

| Supabase template | Subject | HTML body |
| --- | --- | --- |
| Magic link or OTP | Your PenPal sign-in code | [Sign-in template](supabase/templates/magic-link.html) |
| Confirm sign up | Confirm your PenPal email address | [Confirmation template](supabase/templates/confirmation.html) |

Both templates render `{{ .Token }}` as text. The Magic link or OTP template applies to confirmed accounts. The Confirm sign up template applies when confirmations are enabled and the address is new or unconfirmed. Set `APP_URL` to the environment’s app origin and allowlist its `/auth/callback` URL in Supabase. A production build that still uses **Send sign-in link** needs a link-bearing email template on its Supabase project.

When preview shares Supabase with a link-based production build, copy each current email body to a local UTF-8 HTML file before editing. Use the preview branch’s exact `APP_URL` to generate the shared templates. The following commands use the PenPal feature branch origin.

```sh
go run supabase/templates/preview.go https://use-penpal-git-feat-email-cod-0118ed-evanders-projects-83d1e543.vercel.app magic-link current-magic-link.html preview-magic-link.html
go run supabase/templates/preview.go https://use-penpal-git-feat-email-cod-0118ed-evanders-projects-83d1e543.vercel.app confirmation current-confirmation.html preview-confirmation.html
```

Paste the generated bodies into their corresponding Supabase templates and keep the existing subjects. The exact preview callback gets a code. All other callbacks use the original body. Keep the original files to restore the previous templates if needed. Request a production sign-in email after saving and verify that its link still opens the workspace. [Supabase conditional email templates](https://supabase.com/docs/guides/auth/auth-email-templates)

Verify delivery with a new test address and a confirmed test account. In each case, enter the entire code in PenPal, check that the workspace opens, and reload to verify the session persists. For the returning account, try opening the login page in a second browser after requesting a code. Enter the same email address, select **I already have a code** and enter the original code. Check that no replacement email arrives and that only the second browser opens the workspace.

Supabase’s default SMTP only delivers to authorized project team addresses. A test address outside that set needs a configured SMTP provider. [Supabase passwordless email setup](https://supabase.com/docs/guides/auth/auth-email-passwordless) · [Supabase SMTP limits](https://supabase.com/docs/guides/auth/auth-smtp)

## Verify

`npm test` exercises provider metadata and citation formatting, tracking of citation IDs, and owner isolation using the migration in embedded Postgres. Run `npm run lint`, `npm run typecheck`, and `npm run build` for application checks.

For academic release evaluation, see the [200-task matrix and scoring guide](evals/README.md). The scorer reports coverage and the PRD quality gates from held-out reviewer records.

## Discovery jobs API

Subject area and author affiliation country filters use the OpenAlex topic and country vocabularies. An affiliation match describes at least one author’s affiliation. Crossref search is available after clearing those filters and opting in for the current query.

- `POST /api/projects/{id}/discovery` accepts a client-generated job UUID and a `search` payload with the same fields as the existing Discover request. Repeating the UUID with the same project and search returns the existing job.
- `GET /api/projects/{id}/discovery` returns the latest job for that project. `GET /api/jobs/{id}` returns the owner’s current status, attempt, results, and provider coverage. The job UUID can be used to find server logs.
- `POST /api/jobs/{id}/cancel` and `POST /api/jobs/{id}/retry` accept the displayed `attempt`. Repeating an action for an older attempt cannot modify a newer one. A search has up to three attempts, and retries reuse the stored query and filters.

The API records jobs as queued, running, succeeded, failed, or cancelled. Discover reopens the latest job when a researcher returns to a project and checks for progress while it runs. A route callback starts the bounded provider requests after the response. An interrupted attempt expires after 30 seconds, and the next status read records the failure. Cancellation prevents the job from publishing a late result.

Discover, synchronous search, DOI resolution, DOI link checks, and publication status refreshes share one daily allowance per account across all projects. The default is 30 attempts per UTC day. Set `ETTA_DISCOVERY_DAILY_ATTEMPTS` to change that limit. A claimed search attempt can query each selected provider once. The `etta.discovery` log records the provider, trace ID, attempt, latency, response status, reported OpenAlex credits when available, and result count. Search terms and provider URLs are excluded.

## Landing page waitlist

Set `PENPAL_WAITLIST_URL` to the published Google Forms responder link (`forms.gle` or a Google Forms `/viewform` URL). In Google Forms, link **Responses** to the private PenPal waitlist spreadsheet. Confirm a test submission reaches the response tab before enabling collection for visitors. With no responder link configured, the landing page says registration opens soon.
