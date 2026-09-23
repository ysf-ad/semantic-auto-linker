import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { SemanticIndex } = await jiti.import("../src/semantic-index.ts");
const { analyzeNoteContent } = await jiti.import("../src/matcher.ts");
const { VaultIndex } = await jiti.import("../src/vault-index.ts");
const { formatEmbeddingInput } = await jiti.import("../src/embedding-input.ts");
const { splitEmbeddingPassages } = await jiti.import("../src/embedding-passages.ts");
const { removeNonContentHtml } = await jiti.import("../src/non-content.ts");
const { buildSemanticContext } = await jiti.import("../src/text-utils.ts");
const { LocalRelevanceReranker } = await jiti.import("../src/relevance-reranker.ts");

function settings(overrides = {}) {
	return { semanticMode: true, semanticProviderId: "test", semanticSummaryLength: 280,
		semanticTransformersDevice: "cpu", semanticDisplayThreshold: 0.3, semanticAcceptanceThreshold: 0.6,
		semanticTopK: 8, semanticProjectionMetric: "cosine", maxLinksPerNote: 12,
		enableExactMatching: true, enableAliasMatching: true, enableSemanticSuggestions: true,
		skipHeadings: true, skipStructuralTargets: false, excludedFiles: [], excludedFolders: [],
		excludedTargetFiles: [], excludedTargetPatterns: [], ignoredMatchTerms: [], ...overrides };
}

function record(path, text = "", aliases = []) {
	const title = path.split("/").pop().replace(/\.md$/, "");
	return { path, title, aliases, tags: [], text,
		file: { path, basename: title, stat: { mtime: 1 } }, linkTarget: path.replace(/\.md$/, ""),
		normalizedTitle: title.toLowerCase(), titleTokens: title.toLowerCase().split(" "),
		lookupKeys: [title.toLowerCase(), ...aliases.map((a) => a.toLowerCase())] };
}

async function harness(notes, encode, overrides = {}, cache = {}, hydrate = false) {
	const config = settings(overrides);
	const provider = { id: "test", label: "Test encoder", getModelId: () => "test-v3",
		checkAvailability: async () => ({ available: true, reason: null }),
		embed: async (text) => encode(text), embedBatch: async (texts) => texts.map(encode) };
	const vault = { getAll: () => notes, get size() { return notes.length; } };
	const index = new SemanticIndex({ vault: { read: async (file) => notes.find((n) => n.path === file.path).text } },
		vault, { getById: () => provider }, config, cache);
	if (hydrate) await index.hydrateFromCache();
	else await index.rebuild();
	return { index, config, vault, provider, cache };
}

test("keyword overlap cannot inflate unrelated vectors into semantic matches", async () => {
	const notes = [record("Planning.md", "charge and flux ".repeat(80)), record("Electrostatics.md", "electric fields")];
	const { index } = await harness(notes, (text) => text.includes("Planning") ? [1, 0, 0] : [0, 1, 0]);
	const results = await index.findHybridSimilarNotes("charge and flux", "", 5);
	assert.deepEqual(results.map((m) => m.targetTitle), ["Electrostatics"]);
	assert.ok(results.every((m) => m.score >= -1 && m.score <= 1));
});

test("no-answer query returns no matches instead of nearest unrelated notes", async () => {
	const { index } = await harness([record("Databases.md", "transaction isolation")],
		(text) => text.includes("Databases") ? [1, 0, 0] : [0, 1, 0]);
	assert.deepEqual(await index.findHybridSimilarNotes("medieval pottery", "", 5), []);
});

test("passage retrieval finds a relevant section beyond the old summary limit", async () => {
	const notes = [record("Notebook.md", "unrelated introductory material ".repeat(150) + "\nrare mineral spectroscopy")];
	const { index, cache } = await harness(notes, (text) => text.includes("spectroscopy") ? [0, 1, 0] : [1, 0, 0]);
	const results = await index.findHybridSimilarNotes("spectroscopy", "", 5);
	assert.equal(results[0]?.targetPath, "Notebook.md");
	assert.ok(cache["Notebook.md"].passages.length > 1);
	assert.equal(results.length, 1, "passages must not duplicate note results");
});

test("paragraph chunks preserve content and make forward progress", () => {
	for (const text of ["word ".repeat(1000), "x".repeat(4000)]) {
		const chunks = splitEmbeddingPassages(text);
		assert.ok(chunks.length > 1 && chunks.length < 10);
		assert.ok(chunks.every((chunk) => chunk.length <= 1001));
	}
});

test("failed model reports failure without invoking a different encoder", async () => {
	const { index, cache } = await harness([record("Note.md", "some text")], () => { throw Error("model could not load"); });
	assert.equal(index.getStatus().available, false);
	assert.match(index.getStatus().reason, /model could not load/);
	assert.equal(Object.keys(cache).length, 0);
});

test("incomplete or invalid embedding batches do not enter the cache", async () => {
	const { index, cache, provider } = await harness([record("Note.md", "text")], () => [1, 0, 0]);
	index.clearCache();
	provider.embedBatch = async () => [];
	await index.rebuild();
	assert.equal(index.getStatus().available, false);
	assert.match(index.getStatus().reason, /incomplete or invalid/);
	assert.equal(index.getStatus().cachedCount, 0);
	assert.ok(cache["Note.md"], "caller-owned previous cache should not be destroyed");
});

test("same-dimension embeddings from another model are not compared or projected", async () => {
	const notes = [record("A.md"), record("B.md")];
	const cache = Object.fromEntries(notes.map((n) => [n.path, { ...n, providerId: "test", modelId: "old-model",
		mtime: 1, sourceText: n.title, summary: n.title, embedding: [1, 0, 0], updatedAt: 1 }]));
	const { index } = await harness(notes, () => [1, 0, 0], {}, cache, true);
	assert.deepEqual(await index.findHybridSimilarNotes("A", "", 5), []);
	assert.deepEqual(await index.buildProjection(), []);
	assert.equal(index.getStatus().cachedCount, 0);
});

test("deleted notes disappear from both keyword and vector retrieval", async () => {
	const { index } = await harness([record("A.md", "query evidence"), record("B.md", "query evidence")], () => [1, 0, 0]);
	index.removeFile("A.md");
	const results = await index.findHybridSimilarNotes("query", "", 5);
	assert.ok(results.every((m) => m.targetPath !== "A.md"));
});

test("removed and invalidated notes stay absent when approximate search fails", async () => {
	for (const operation of ["removeFile", "invalidateFile"]) {
		const { index } = await harness([record("A.md", "query evidence"), record("B.md", "query evidence")], () => [1, 0, 0]);
		index[operation]("A.md");
		index.annIndex = { searchKNN: () => { throw new Error("index unavailable"); } };
		const results = await index.findSimilarNotes(["query"], "", 5);
		assert.deepEqual(results.get("query").map((match) => match.targetPath), ["B.md"]);
	}
});

test("relevance preparation exposes an actionable failure instead of appearing ready", async () => {
	const { index, provider } = await harness([record("A.md", "query evidence")], () => [1, 0, 0]);
	provider.rerank = async () => { throw new Error("model unavailable offline"); };
	await assert.rejects(index.prepareMatching(), /turn off AI matching/);
	assert.equal(index.getStatus().available, false);
	assert.match(index.getStatus().reason, /model unavailable offline/);
});

test("relevance runtime failures back off across queued requests and can recover", async () => {
	const reranker = new LocalRelevanceReranker();
	let calls = 0;
	reranker.scorer = Promise.resolve(async () => { calls++; throw new Error("inference failed"); });
	const pairs = [{ query: "query", passage: "passage" }];
	const results = await Promise.allSettled([reranker.score(pairs), reranker.score(pairs), reranker.score(pairs)]);
	assert.ok(results.every((result) => result.status === "rejected"));
	assert.equal(calls, 1);
	reranker.failedUntil = 0;
	reranker.scorer = Promise.resolve(async () => [2]);
	assert.deepEqual(await reranker.score(pairs), [2]);
});

test("legacy cache cannot override the selected neural provider", async () => {
	const notes = [record("A.md")];
	const cache = { "A.md": { ...notes[0], providerId: "local-fallback", modelId: "local-fallback:hash-384:v1",
		mtime: 1, sourceText: "A", summary: "A", embedding: [1, 0, 0], updatedAt: 1 } };
	const { index } = await harness(notes, () => [1, 0, 0], {}, cache, true);
	assert.equal(index.getStatus().providerId, "test");
	assert.equal(index.getStatus().available, false);
	assert.equal(index.getStatus().cachedCount, 0);
	assert.match(index.getStatus().reason, /legacy word hashes/);
	assert.deepEqual(await index.findHybridSimilarNotes("A", "", 5), []);
});

test("explicit exclusion applies to passage and lexical candidates", async () => {
	const { index } = await harness([record("A.md", "query evidence"), record("B.md", "query evidence")], () => [1, 0, 0],
		{ excludedTargetFiles: ["A.md"] });
	assert.deepEqual((await index.findHybridSimilarNotes("query", "", 5)).map((m) => m.targetPath), ["B.md"]);
});

test("duplicate titles and shared aliases abstain instead of choosing index order", async () => {
	const source = record("Source.md", "Overview and shared name.");
	const notes = [source, record("One/Overview.md", "", ["shared name"]), record("Two/Overview.md", "", ["shared name"])];
	const { vault, config } = await harness(notes, () => [1, 0, 0], { semanticMode: false });
	const result = await analyzeNoteContent(source, source.text, vault, config);
	assert.deepEqual(result.suggestions, []);
});

test("two title-cased words do not automatically create a first-name alias", async () => {
	const source = record("Source.md", "Forced changes need review.");
	const notes = [source, record("Forced Ranking.md")];
	const { vault, config } = await harness(notes, () => [1, 0, 0], { semanticMode: false });
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config)).suggestions, []);
});

test("an existing link cannot disambiguate a shared title by elimination", async () => {
	const source = record("Source.md", "[[One/Overview]]\nOverview");
	const { vault, config } = await harness([source, record("One/Overview.md"), record("Two/Overview.md")], () => [1, 0, 0], { semanticMode: false });
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config)).suggestions, []);
});

test("a lower-ranked close semantic rival prevents arbitrary inline linking", async () => {
	const source = record("Source.md", "Rare mineral spectroscopy reveals crystalline structures.");
	const { vault, config } = await harness([source, record("A.md"), record("B.md"), record("C.md")], () => [1, 0, 0]);
	let calls = 0;
	const semantic = { findHybridSimilarNotes: async () => { calls++; return [0.7, 0.5, 0.69].map((score, i) => ({
		targetPath: `${String.fromCharCode(65 + i)}.md`, targetTitle: String.fromCharCode(65 + i),
		targetLink: String.fromCharCode(65 + i), score,
	})); } };
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config, semantic)).suggestions, []);
	assert.ok(calls > 0, "the semantic stage must have run");
});

test("acronym initials alone cannot link an unrelated phrase", async () => {
	const source = record("Source.md", "Please count apples. We use principle component analysis.");
	const notes = [source, record("PCA.md", "", ["principal component analysis"])];
	const { vault, config } = await harness(notes, () => [1, 0, 0], { semanticMode: false });
	const result = await analyzeNoteContent(source, source.text, vault, config);
	assert.equal(result.suggestions.length, 1);
	assert.equal(result.suggestions[0].matchedText, "principle component analysis");
	assert.equal(result.suggestions[0].targetTitle, "PCA");
});

test("comments cannot generate editable link suggestions", async () => {
	const source = record("Source.md", "%% Secret Topic %%\n<!-- Secret Topic -->\nVisible Topic");
	const notes = [source, record("Secret Topic.md"), record("Visible Topic.md")];
	const { vault, config } = await harness(notes, () => [1, 0, 0], { semanticMode: false });
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config)).suggestions.map((s) => s.targetTitle), ["Visible Topic"]);
});

test("Obsidian frontmatter aliases are indexed and renamed drawing files are excluded", async () => {
	const files = [record("Physics.md").file, record("Homework.md").file];
	const index = new VaultIndex({ vault: { getMarkdownFiles: () => files }, metadataCache: {
		getFileCache: (file) => ({ frontmatter: file.path === "Homework.md"
			? { "excalidraw-plugin": "parsed" } : { aliases: ["Electricity"], tags: ["science"] } }),
	} }, settings());
	await index.rebuild();
	assert.equal(index.size, 1);
	assert.deepEqual(index.getByPath("Physics.md").aliases, ["Electricity"]);
	assert.deepEqual(index.getByPath("Physics.md").tags, ["science"]);
});

test("EmbeddingGemma and BGE use their documented query/document instructions", () => {
	assert.equal(formatEmbeddingInput("question", "embeddinggemma", "query"), "task: search result | query: question");
	assert.equal(formatEmbeddingInput("Title\nBody", "embeddinggemma", "document"), "title: Title | text: Body");
	assert.match(formatEmbeddingInput("question", "bge-small-en-v1.5", "query"), /^Represent this sentence/);
	assert.equal(formatEmbeddingInput("Title\nBody", "MiniLM", "document"), "Title\nBody");
});

test("SVG paths and script/style payloads do not become searchable prose or links", async () => {
	const source = record("Source.md", 'Visible Topic <svg><g><text>Secret Topic</text></g></svg><script>Secret Topic</script><style>Secret Topic</style>');
	assert.equal(removeNonContentHtml(source.text).trim(), "Visible Topic");
	const { vault, config } = await harness([source, record("Secret Topic.md"), record("Visible Topic.md")], () => [1, 0, 0], { semanticMode: false });
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config)).suggestions.map((s) => s.targetTitle), ["Visible Topic"]);
});

test("bare URLs cannot generate editable links", async () => {
	const source = record("Source.md", "https://example.com/SecretTopic\nVisible Topic");
	const { vault, config } = await harness([source, record("SecretTopic.md"), record("Visible Topic.md")], () => [1, 0, 0], { semanticMode: false });
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config)).suggestions.map((s) => s.targetTitle), ["Visible Topic"]);
});

test("vault query prewarming uses bounded batches and reuses cached queries", async () => {
	const { index, provider } = await harness([record("Note.md", "text")], () => [1, 0, 0]);
	const batches = [];
	provider.embedBatch = async (texts) => {
		batches.push(texts.length);
		assert.ok(texts.length <= 16, "query batches must not grow with the vault");
		return texts.map(() => [1, 0, 0]);
	};
	const queries = Array.from({ length: 137 }, (_, i) => `query ${i}`);
	await index.prewarmSimilarQueries(queries, 8);
	assert.equal(batches.reduce((sum, size) => sum + size, 0), queries.length);
	const count = batches.length;
	await index.prewarmSimilarQueries(queries, 8);
	assert.equal(batches.length, count);
});

test("semantic context cannot leak neighboring project bullets", () => {
	const source = "- Project A: unrelated shipping tool\n- Project B: pricing intelligence for merchants\n- Project C: photography editor";
	const start = source.indexOf("pricing intelligence");
	assert.equal(buildSemanticContext(source, start, start + 20), "- Project B: pricing intelligence for merchants");
});

test("HTML attributes stay untouched while visible text remains matchable", async () => {
	const source = record("Source.md", '<div class="SecretTopic">Visible Topic</div>');
	const { vault, config } = await harness([source, record("SecretTopic.md"), record("Visible Topic.md")], () => [1, 0, 0], { semanticMode: false });
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config)).suggestions.map(s => s.targetTitle), ["Visible Topic"]);
});

test("numeric dates are not semantic anchors", async () => {
	const source = record("Source.md", "2025-01-06");
	const { vault, config } = await harness([source, record("Diary.md")], () => [1, 0, 0]);
	let calls = 0;
	const semantic = { findHybridSimilarNotes: async () => { calls++; return []; } };
	assert.deepEqual((await analyzeNoteContent(source, source.text, vault, config, semantic)).suggestions, []);
	assert.equal(calls, 0);
});

test("identifier-bearing phrases cannot map to a different numeric label", async () => {
	const { index } = await harness([record("Lecture 2025-02-07.md", "2025-01-06")], () => [1, 0, 0]);
	assert.deepEqual(await index.findHybridSimilarNotes("lecture 2025-01-06", "", 5, undefined, "lecture 2025-01-06"), []);
});

test("cross-encoder ranks relevance without replacing cosine with logits", async () => {
	const { index, provider } = await harness([record("Wrong.md", "distractor"), record("Right.md", "answer")], () => [1, 0, 0]);
	provider.rerank = async pairs => pairs.map(p => p.passage.includes("Right") ? 8 : -8);
	const results = await index.findHybridSimilarNotes("question", "", 5);
	assert.deepEqual(results.map(r => r.targetTitle), ["Right"]);
	assert.equal(results[0].score, 1);
	assert.equal(results[0].relevanceScore, 8);
});

test("phrase evidence and contextual evidence must agree within a passage", async () => {
	const { index, provider } = await harness([record("Note.md", "topic")], () => [1, 0, 0]);
	provider.rerank = async pairs => pairs.map(p => p.query.includes("context") ? -5 : 8);
	assert.deepEqual(await index.findHybridSimilarNotes("topic", "", 5, undefined, "different context"), []);
});

test("reranker failure does not fall back to unchecked matches", async () => {
	const { index, provider } = await harness([record("Note.md", "topic")], () => [1, 0, 0]);
	provider.rerank = async () => { throw Error("relevance model unavailable"); };
	assert.deepEqual(await index.findHybridSimilarNotes("topic", "", 5), []);
	assert.match(index.getStatus().reason, /relevance model unavailable/);
});

test("cached relevance is reused but changed passages are rescored", async () => {
	const note = record("Note.md", "topic");
	const { index, provider } = await harness([note], () => [1, 0, 0]);
	let count = 0;
	provider.rerank = async pairs => { count += pairs.length; return pairs.map(() => 8); };
	await index.findHybridSimilarNotes("topic", "", 5);
	const first = count;
	await index.findHybridSimilarNotes("topic", "", 5);
	assert.equal(count, first);
	await index.updateFileEmbedding(note, note.file, "changed passage");
	await index.findHybridSimilarNotes("topic", "", 5);
	assert.ok(count > first);
});

test("even high-scoring AI suggestions require explicit acceptance", async () => {
	const source = record("Source.md", "Rare mineral spectroscopy reveals crystalline structures.");
	const { vault, config } = await harness([source, record("Mineralogy.md")], () => [1, 0, 0]);
	const semantic = { findHybridSimilarNotes: async () => [{ targetPath: "Mineralogy.md", targetTitle: "Mineralogy", targetLink: "Mineralogy", score: 0.99, relevanceScore: 8 }] };
	const result = await analyzeNoteContent(source, source.text, vault, config, semantic);
	assert.ok(result.suggestions.length > 0);
	assert.ok(result.suggestions.every(s => !s.accepted));
});
