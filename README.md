# PenPal and Etta

A private research workspace for creating a project, discovering records from OpenAlex and Crossref, saving sources, and inserting a verified reference into a literature-review draft. The workflow uses the approved PenPal mark, Lucide outline icons, a desktop Etta panel, and mobile bottom sheets.

## Run locally

1. Use Node.js 22.13 or newer and run `npm ci`.
2. Copy `.env.example` to `.env.local`. Set `APP_URL` to the app origin and configure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` from a dedicated development project. The secret key is server-only.
3. Apply the committed migrations in `supabase/migrations` to that development project. Enable email sign-in in Supabase Auth. Include `{{ .Token }}` in the Magic Link and Confirm Signup email templates so both returning and new users receive a six-digit sign-in code. For code-only emails, omit the credential-bearing link. Keep the app's `/auth/callback` URL on the allowlist for existing sign-in links.
4. Set `OPENALEX_API_KEY` for sustained discovery traffic and `CROSSREF_MAILTO` for the Crossref polite pool.
5. Run `npm run dev` and open http://localhost:3000.

Discover sends search terms to OpenAlex and can also include Crossref with a per-query opt-in. It keeps results from the provider that responded if the other fails. Exact DOI matches appear as one result with both records available for review. Crossref search returns bibliographic metadata, and the abstract filter searches OpenAlex. Saving a result checks DOI, title, first author, and publication year using the provider records. A metadata match and source access are shown independently of claim support. Projects can use APA 7 or Harvard (Cite Them Right, 12th ed.). The citation picker inserts source IDs, and changing style updates citation and bibliography text while preserving their links. Citation style and draft changes use the same version check.

**Add by DOI** accepts a DOI or a DOI.org link in Literature. It resolves the exact identifier through OpenAlex and Crossref and reuses the saved source ID when the DOI already exists in the project. Crossref-only records are saved as metadata and require corroboration before appearing in the verified citation picker.

**Add manually** saves bibliographic details for a work without a DOI. The title is required. Identical entries in the same project reuse the same source ID. Manual entries appear in the source library, citation picker, and draft references with a **User supplied** label.

Saving a new source checks its title, first author's surname, and year against saved sources in that project. Possible duplicates open a comparison. Open the existing source to leave the library as it is, or choose **Keep separate** to save the incoming record with its own ID. The database rechecks candidates before writing so concurrent saves can trigger another comparison.

Open a saved source and choose **Attach text** to paste an excerpt or full text, or upload a UTF-8 `.txt` file. Each entry records its locator, origin, and the researcher's rights attestation. The text is private to the project and can be removed from the source detail. Bibliographic verification and claim support are tracked independently.

The **Evidence** tab ranks keyword matches in text attached to the current project. Results show the exact passage, its source, and its locator. Each result opens the same passage in source detail. Search runs inside Postgres, and removing an attachment removes its indexed passages.

When an OpenAI key is configured, **Synthesis by theme** groups verbatim excerpts from up to 12 of the current search results. It samples across sources before using additional passages from a source. Each excerpt links back to its saved location. Follow-up questions describe areas to investigate within the reviewed evidence. Synthesis shares the model allowance with meaning searches and matrix suggestions.

In **Write**, save a draft, select a statement in a paragraph with a citation, and choose **Check claim**. Assess the statement against an attached passage or the cited source's available abstract. Metadata-only sources are recorded as **Not assessed**. Each assessment records the draft revision, claim location, evidence access, rationale, and model when used. **Saved claim checks** shows earlier revisions and lets a researcher add a correction alongside Etta's assessment.

New projects start with an editable chapter outline for their pathway and study mode. Doctoral projects offer monograph and article-based structures, while research papers offer IMRaD, qualitative, and theoretical structures. In **Write**, use the chapter outline to navigate, rename, reorder, and add chapters or subsections. Moving a chapter also moves its text, citations, and subsections. **Save draft** saves text and outline together. Existing unstructured drafts open under Literature review or Background with their original text and citation IDs.

**Write** autosaves after a short pause and shows its save state beside the draft controls. Unsaved edits are recovered in the same browser tab when session storage is available. Reconnection retries a pending save, and a conflicting edit stays available to copy while the saved manuscript remains current. **Revision history** compares saved versions and restores an earlier manuscript and citation style as a new revision. History starts with the current saved draft when the feature first runs for an existing project.

**Import manuscript** accepts DOCX, text-based PDF, and UTF-8 TXT up to 3 MB. The project retains the original file for download. Review the extracted text and map each section to an existing chapter or a new one. Applying the mapping appends the selected content as a new revision, with a link to the original in revision history. Scanned pages and extraction limits are marked for review. Imported citations remain plain text until linked to saved sources.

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

For a hosted preview, apply the analysis run migration and provision the worker image on an approved Linux Docker host. Set `PENPAL_ANALYSIS_IMAGE` to its immutable digest or local image ID and start `python3 workers/analysis/gateway.py` behind a TLS reverse proxy. Route the configured worker URL to the broker’s loopback `/v1/run` endpoint. Set the same URL-safe random `PENPAL_ANALYSIS_WORKER_TOKEN` on the broker and PenPal, and set `PENPAL_ANALYSIS_WORKER_URL` and `PENPAL_ANALYSIS_RUNNER_SHA256` on PenPal. The runner hash must match the byte-for-byte `runner.py` included in the image. Keep these values in server environment settings. Give the broker a proxy timeout above 33 seconds and an input limit of six MiB. Keep analysis disabled for live data until the preview verifies the configured worker and the release gates pass.

Choose **Review manuscript** in Write to inspect findings for the latest saved draft. The review checks structure, certainty or causal wording, methods, existing claim assessments, limitations, cross-chapter statements, references, and matching text within the manuscript. Open a finding’s paragraph or source to inspect it. Save acknowledgements or resolutions against the checked revision. Critical findings stay visible until the review no longer detects them. Manuscript changes are made in Write.

**Export manuscript** previews a saved revision before downloading an editable DOCX. Export the current saved draft from **Write** or choose a past revision in **Revision history**. DOCX uses A4 pages with automatic page numbers, retains heading levels and supported inline formatting, and links formatted citations to the generated reference list. Export warnings can be downloaded separately.

The export preview includes a downloadable readiness checklist for the selected revision. Draft DOCX remains available with open findings. Confirm the checklist to use the **Verified ready** label for this export after critical issues are corrected, major findings have a review decision, and the checks complete. If the saved evidence changes while the dialog is open, refresh before downloading.

Under **Document requirements**, upload a programme guide or journal instructions and cite the rule’s page or section. Apply the rule to the entire manuscript or an outline section. Saved profile revisions retain earlier wording and links to the original private files.

**Citation audit** shows unresolved citations, adjacent repeats, possible duplicate references, incomplete bibliography fields, and unused saved references. It links to the affected citation or source. Existing unresolved citations stay in the draft with warnings during subsequent saves. **Check DOI links** checks cited identifiers in the saved revision against the DOI resolver and saves definitive results. PenPal leaves publisher and other site links untested.

Saved sources show publication updates supplied by Crossref and retraction signals from OpenAlex, with the provider and check date. The source's **Check publication status** action refreshes available records. Related claim checks and the citation audit surface publication notices independently of the assessment and bibliographic verification. Sources without available provider data show **Retraction status unknown**.

The **Matrix** tab compares aims, context, methods, sample, findings, limitations, and relevance across saved sources. Researchers can record a detail, mark it as not reported, or leave it as not reviewed. A detail can link to an exact passage from that source. The matrix keeps the detail if the attachment is removed and clears its evidence link. Edits use a version check to protect concurrent work.

When `OPENAI_API_KEY` is configured, a matrix editor can ask Etta to suggest a verbatim excerpt from the selected source. Each request requires confirmation before sending up to 16 passages from that source to OpenAI. The server checks the returned quote against the actual passage. Researchers review and save the suggestion themselves. Suggestions and meaning searches share the per-account model allowance.

To enable **Include matches by meaning** in a development environment, configure the server-only `OPENAI_API_KEY` and apply the pgvector migration. Each opted-in search sends its query and up to 24 passages that still need embeddings to OpenAI. The project keeps those embeddings for later searches and deletes them with their passages. Keyword results remain available when meaning search fails or its allowance is reached. The current semantic search allowance is 60 attempts per account per UTC day, with 10 seconds between attempts.

## Verify

`npm test` exercises provider metadata and citation formatting, tracking of citation IDs, and owner isolation using the migration in embedded Postgres. Run `npm run lint`, `npm run typecheck`, and `npm run build` for application checks.

## Discovery jobs API

- `POST /api/projects/{id}/discovery` accepts a client-generated job UUID and a `search` payload with the same fields as the existing Discover request. Repeating the UUID with the same project and search returns the existing job.
- `GET /api/projects/{id}/discovery` returns the latest job for that project. `GET /api/jobs/{id}` returns the owner’s current status, attempt, results, and provider coverage. The job UUID can be used to find server logs.
- `POST /api/jobs/{id}/cancel` and `POST /api/jobs/{id}/retry` accept the displayed `attempt`. Repeating an action for an older attempt cannot modify a newer one. A search has up to three attempts, and retries reuse the stored query and filters.

The API records jobs as queued, running, succeeded, failed, or cancelled. Discover reopens the latest job when a researcher returns to a project and checks for progress while it runs. A route callback starts the bounded provider requests after the response. An interrupted attempt expires after 30 seconds, and the next status read records the failure. Cancellation prevents the job from publishing a late result.

Discover, synchronous search, DOI resolution, DOI link checks, and publication status refreshes share one daily allowance per account across all projects. The default is 30 attempts per UTC day. Set `ETTA_DISCOVERY_DAILY_ATTEMPTS` to change that limit. A claimed search attempt can query each selected provider once. The `etta.discovery` log records the provider, trace ID, attempt, latency, response status, reported OpenAlex credits when available, and result count. Search terms and provider URLs are excluded.
