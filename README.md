<p align="center">
  <img src="assets/hero-banner.png" alt="Semantic Auto-Linker 1.1 — Safe, review-before-write auto-linking with local AI & 3D semantic space" width="900">
</p>

<p align="center">
  <a href="https://github.com/ysf-ad/semantic-auto-linker/stargazers"><img src="https://img.shields.io/github/stars/ysf-ad/semantic-auto-linker?style=social" alt="GitHub stars"></a>
  <a href="https://github.com/ysf-ad/semantic-auto-linker/releases"><img src="https://img.shields.io/github/v/release/ysf-ad/semantic-auto-linker" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT"></a>
</p>

**Semantic Auto-Linker runs locally and works offline after the initial model downloads.** The built-in models process your notes entirely on your device. No API key, account or cloud service is required.

- Review inline and footer wiki-links before applying them and undo edits in the editor.
- Find related notes and concepts with local semantic search and reranking.
- Preview the impact on your vault’s graph and explore related notes in 3D.

## Best for

- Large vaults (tested on 9k–10k notes)
- UUID / GUID / Zettelkasten vaults using `frontmatter.title`
- Sparse-graph users and research / PKM vaults
- Anyone who wants strict review-before-write linking with zero cloud dependency

## Built for large vaults (1.1)

![Same-workload latency benchmark comparing 1.0.14 vs 1.1](assets/benchmark-9k-notes.png)

On identical workloads with no sampling or skipped work: 3D PCA on `9,000 × 384` vectors dropped from `14.2 s` to `431 ms` (**33×**), 20 live sidebar scans on a 9k-note vault dropped from `4.56 s` to `218 ms` (**21×**), and 3,000-point k-NN link construction dropped from `1.91 s` to `29 ms` (**66×**). Separately, `1.1` defers HNSW/MiniSearch indexing out of Obsidian startup until first search, caches full-vault PCA with progressive expansion (`1,500` → `3,000` → `5,000` → `All` + Fast WebGL mode), adds **Folder** and **Near active note** views in Embedding Explorer, and pools labels to 60 DOM elements.

## Preview links before applying them

![Before and after vault graph](assets/before-after.png)

Semantic Auto-Linker previews how accepted suggestions reshape your vault graph before anything is written.

## Explore your semantic note space

![Embedding Explorer opens with 1,500 notes, switches to All and rotates the 10,000-note map](assets/semantic-space-explorer.gif)

*Sped-up preview of the development build with synthetic data and simplified controls. Choose **Display** then **All** to see the full vault.*

Obsidian's graph view shows the links you already made. Semantic Auto-Linker also shows the relationships your vault implies.

The embedding explorer projects your vault into a semantic vector space, where similar notes and extracted concepts appear close together even when they are not linked yet. Use it to spot clusters, isolated ideas, and relationships your existing graph does not show.

## Watch whole-vault review build live

![Live whole-vault graph build](assets/live-graph-build.gif)

Run a vault-wide scan, choose exact matches, AI matches, or both, and review every suggestion while the graph preview updates. You can close the modal while the scan continues in the background.

## Suggestions while you write

![Live sidebar suggestions](assets/live-suggestions.png)

Keep a sidebar open for contextual link suggestions with confidence, source type, context, and one-click target exclusion.

## Features

- Analyze the current note and review suggested inline `[[links]]` (undo-safe `editor.transaction()` edits)
- Analyze the whole vault with cancellable background scans and graph impact preview before applying
- Explore your vault in 2D/3D semantic space with PCA note/concept views and **Folder** filtering
- Choose exact matches, AI matches, or both before each whole-vault scan
- Exclude or retarget noisy suggestions directly from review rows
- `frontmatter.title` support with safe `[[file|Title]]` wikilinks for UUID/GUID-named vaults
- Switch insertion mode per review:
  - `Inline` updates matched text in place
  - `Footer` writes accepted targets into a footer section
- Strong safety rules:
  - skip frontmatter, HTML tags/attributes, comments, bare URLs, and numeric dates
  - skip fenced code (including nested fences) and inline code
  - skip existing wikilinks and Markdown links
  - skip self-links and avoid duplicate link targets in the same note
- Deterministic matching for titles, aliases, normalization, and acronyms
- Local semantic retrieval with a built-in embedding model + cross-encoder reranker, or Ollama
- Persistent whole-vault review state with background refresh when notes change

## Semantic mode

Semantic matching is enabled by default and uses the built-in local models.

Long notes are indexed as overlapping passages so a relevant section can be found beyond the introduction. Keyword and vector retrieval are combined by rank, while semantic thresholds use vector similarity rather than inflated keyword scores. Weak or ambiguous inline matches are omitted.

Built-in-model matching also checks shortlisted passages with a local MiniLM cross-encoder. Its model files download from Hugging Face on first use; your note text is processed on your device, not sent to a hosted inference service. This additional relevance model is currently used with the built-in provider, not Ollama. First scans do more work; repeat scans reuse cached judgments. AI suggestions start unselected and require acceptance in review, including when their similarity score is high.

After updating from a version that used **Local fallback (offline)**, run **Build semantic embeddings** once. Those older caches contain word hashes, not learned semantic embeddings. Model failures now report an error instead of silently substituting hashes. The first passage-based build processes more text and may take longer; subsequent builds reuse unchanged cached notes.

Current provider support:
- Built-in local model through Transformers.js
- Ollama

Typical setup:
1. In Obsidian, open **Settings → Community plugins → Semantic Auto-Linker**.
2. Keep **Semantic provider** set to **Local model (built-in)**.
3. Keep **Local compute** set to **Auto**. It tries graphics acceleration when Obsidian exposes it, then falls back to the processor.
4. Run **Build semantic embeddings**. The default local model downloads automatically on first use and is cached locally.

Optional Ollama setup:
1. Install and run [Ollama](https://ollama.com/).
2. Pull an embedding model, for example:
   - `ollama pull embeddinggemma`
3. Select the Ollama provider and model.
4. Run **Build semantic embeddings**.

## Privacy and network behavior

- The plugin is local/offline by default for deterministic linking.
- The built-in embedding and reranking models download from Hugging Face on first use. Once both are cached, semantic matching works offline. Switching models or clearing the cache may require another download.
- When semantic mode uses Ollama, the plugin sends note-derived text to the configured Ollama endpoint, which defaults to `http://127.0.0.1:11434`. If you choose a remote endpoint, that text leaves your device.
- Auto-maintenance can rebuild the note index and semantic cache after vault changes if you enable it in settings.
- No telemetry or analytics are included.
- No cloud service is required.

## Commands

- `Open control panel`
- `Analyze current note for safe links`
- `Auto-link current selection`
- `Analyze whole vault for safe links`
- `Show embedding explorer`
- `Build or rebuild semantic index`
- `Build or rebuild note index`
- `Show related notes`

## Development

Install dependencies:

```bash
npm install
```

Build:

```bash
npm run build
```

Lint:

```bash
npm run lint
```

Semantic regression tests:

```bash
npm run test:semantic
```

Isolated retrieval regression tests (no model download or personal vault required):

```bash
npm run test:retrieval
```

Local relevance-model probes (downloads model files on first run):

```bash
npm run test:relevance
```

Dev vault sync:

```bash
npm run build:dev-vault
```

## Manual install

Copy these files into:

```text
<Vault>/.obsidian/plugins/semantic-auto-linker/
```

Files:
- `main.js`
- `manifest.json`
- `styles.css`

Then reload Obsidian and enable the plugin in **Settings → Community plugins**.

## Known limitations

- Semantic suggestions are still more conservative and less reliable than deterministic title/alias matches.
- Semantic quality depends heavily on the local embedding model.
- The plugin is currently desktop-only.

## License

Semantic Auto-Linker is released under the MIT license.

## Release

Marketplace release assets:
- `main.js`
- `manifest.json`
- `styles.css`

`manifest.json` and `versions.json` must be updated together for each release version.
