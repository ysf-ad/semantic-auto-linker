# Retrieval quality pass

## Problems addressed

- The Transformers web bundle detected Electron's Node globals and selected an unavailable native ONNX backend. The build now scopes browser runtime detection to that dependency. CPU inference uses WASM in Obsidian.
- Failed neural embedding builds silently substituted 384-dimensional word hashes. Hash collisions are not semantic evidence. Failed builds now expose the error; existing hash caches cannot supply semantic links or projections.
- Raw keyword scores were combined with cosine scores and then boosted by folder names, tags, and acronym initials. Scores could exceed 1. Retrieval now uses MiniSearch's BM25-based ranking and reciprocal rank fusion; the displayed match score remains cosine similarity, not a calibrated probability.
- Only the beginning of a note was embedded. Overlapping passages now cover the cleaned note; note vectors for PCA are normalized passage means. Retrieval searches passage vectors and deduplicates note results.
- SVG, scripts, styles, and hidden comments polluted retrieval. Renamed Excalidraw notes are excluded through their frontmatter, not only their filename.
- Aliases were read from the wrong metadata-cache field. Explicit frontmatter aliases and tags are now read correctly.
- Ambiguous titles/aliases no longer resolve to the first indexed file. Initial letters alone cannot establish an acronym expansion. Arbitrary title-cased words no longer imply a person's first name.

## Sources and tradeoffs

- [Microsoft's hybrid ranking documentation](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking) explains why BM25 and vector scores cannot be added directly and describes reciprocal rank fusion.
- [Sentence Transformers retrieve-and-rerank guidance](https://www.sbert.net/examples/sentence_transformer/applications/retrieve_rerank/README.html) recommends candidate retrieval followed by pairwise reranking for stronger relevance judgments. The built-in provider now uses `Xenova/ms-marco-MiniLM-L-6-v2` on shortlisted passages. Ollama does not use this additional model. Both phrase and contextual evidence must pass within the same passage; raw logits are kept separate from cosine scores.
- [EmbeddingGemma's model card](https://ai.google.dev/gemma/docs/embeddinggemma/model_card#prompt-instructions) specifies distinct query and document prompts. The local ONNX model also requires its `sentence_embedding` output, as shown in the [ONNX model card](https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX).
- [BGE's Transformers.js model card](https://huggingface.co/Xenova/bge-small-en-v1.5) documents its query instruction.

The default model remains MiniLM. No claim is made that one cosine threshold is calibrated across every model or domain. The conservative thresholds trade recall for fewer false links. Initial indexing and cache size increase with passage count. Handwritten diagrams and PDF attachments are not OCR'd by this plugin.

## Validation

- `npm run test:retrieval` exercises score inflation, no-answer queries, long-note recall, failed/invalid embedding batches, model isolation, exclusions, deleted notes, ambiguous labels, acronym collisions, comments, metadata aliases, and HTML payloads with deterministic encoders.
- `tests/browser-embedding-smoke.mjs` bundles the real provider and runs MiniLM CPU inference in Chromium with Node-like globals present. It verifies vector shape and a positive/negative semantic comparison. It accepts an optional path to a local Playwright module.
- `tests/retrieval-audit.mjs <vault> <private-output.json> transformers` reads a vault without editing notes or plugin data. Reports include private note titles and should remain outside tracked files. The harness excludes hidden folders and generated drawings and honors file/folder exclusions.
- The older `test:semantic` suite depends on mutable dev-vault notes and local provider settings. Eight tests already failed before this pass. Its fallback test has been updated to require an explicit model error. Those fixture-dependent failures are not a reliable quality benchmark.

Fewer suggestions alone do not prove improved precision. Compare relevant and irrelevant queries, manually inspect link anchors and targets, and use a labeled held-out set before making a broad accuracy claim or a release.

### Local read-only audit

A real-vault audit indexed 367 eligible Markdown notes with MiniLM passage embeddings. The first vault-wide scan took 10.5 seconds and the repeat scan took 3.2 seconds, excluding initial embedding generation. These are local measurements, not a 10,000-note performance guarantee. Drawing documents, hidden directories, and configured exclusions are omitted.

Targeted queries recovered relevant sections about radar scheduling, options Greeks, sorting, and product search. The initial "graph traversal" example was not a verified positive: its assignment covered linked-list traversal. The reranker subsequently rejected that result. Four unrelated queries returned no matches. Some other queries also returned nothing, so recall still needs evaluation. Inline suggestions require human review; this small, exploratory audit is not a labeled precision/recall benchmark.

## Relevance experiment

The first complete reranked audit took 26.9 seconds, versus 2.6 seconds for a repeat scan in the same process, excluding embedding generation. Results are hardware- and corpus-dependent. Reranking is bounded to shortlisted candidates, three passages per candidate, and batches of eight pairs. Cached judgments include their full query, context, and passage text, so edited notes cannot reuse a stale judgment. Failures do not silently fall back to unchecked semantic suggestions.

After adding the source note title and nearest section heading to line-bounded context, the final local audit took 24.8 seconds and 2.2 seconds on repeat, with 21 semantic suggestions. The comparison is exploratory: the vault is live, model quantization can vary slightly with batching, and fewer results do not establish precision. Search still retained the sorting, product search, radar scheduling, options Greeks, and chatbot examples, while the Auto-Linker project moved above the CLI skill result.

The cross-course assignment link, philosophy-to-calculus link, and student-ID-to-lab link were removed in that audit. Dates are not semantic anchors, numeric identifiers require literal label support, and HTML attributes are protected. Semantic suggestions now start unselected; the explicit threshold-accept action remains available. These general safeguards do not encode particular courses, filenames, or the user's identity.

Both six- and twelve-layer MiniLM cross-encoders were tested. The larger variant did not consistently resolve incidental mentions or the acceptance-cutoff issue, so it was not adopted. Ten independent synthetic positive/distractor probes verify ordering and report cutoff recall separately. The six-layer model ranked all positives above distractors, but its conservative zero-logit cutoff rejected one correct sorting explanation. This is a known recall limitation, not a calibrated universal acceptance threshold. The real assignment's longer sorting passages did pass. Incidental mentions, generic anchors, and entity disambiguation remain limitations; this is not a claim of perfect linking quality.

## Push verification (2026-09-23)

- The isolated suite now covers 33 cases, including removal/invalidation when approximate search fails, relevance-model startup errors, and backoff after inference failures. It runs in the existing GitHub build workflow without model downloads.
- Production build, lint, real-model probes, and the Chromium/Electron-globals smoke test passed locally. The old mutable-vault suite had the same eight failures with both the previous source and this pass; it is not reported as green.
- A fresh read-only audit covered 371 eligible notes with no pending embeddings. It produced 246 suggestions, including 21 unselected semantic suggestions. Scans took 36.5 seconds initially and 4.2 seconds on repeat, excluding embedding generation. These measurements are not directly comparable to the earlier smaller live-vault run and do not establish 10k-note performance.
- Private notes, caches, and detailed audit reports are excluded from the commit. This verification supports a source push, not a claim of release-grade matching accuracy across arbitrary vaults.
