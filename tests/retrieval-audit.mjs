import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createDevVaultHarness } from "./dev-vault-harness.mjs";

// Read-only vault audit. Keep reports outside tracked files: they contain note titles.
const [vault = "dev-vault", output = "temp-sample/retrieval-audit.json", provider = "transformers", cacheInput = `${output}.cache.json`] = process.argv.slice(2);
let cache;
try { cache = JSON.parse(await fs.readFile(cacheInput, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
let lastProgress = 0;
const harness = await createDevVaultHarness({ vault, cache, settings: { semanticProviderId: provider, semanticMode: true }, onProgress(p) {
	if (Date.now() - lastProgress > 10000 || p.stage === "complete") {
		console.log(`${p.stage}: ${p.current}/${p.total}`);
		lastProgress = Date.now();
	}
} });
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(`${output}.cache.json`, JSON.stringify(harness.semanticCache));
const queries = [
	"computing derivatives", "matrix eigenvalues", "electrical charge and flux",
	"training neural networks", "database normalization", "sorting algorithms",
	"probability distributions", "integration by substitution", "graph traversal",
	"thread synchronization", "tennis serve technique", "bread dough fermentation",
	"medieval pottery restoration", "quantum banana teleportation",
	"tracking competitor prices for online stores", "semantic product search API",
	"reinforcement learning for radar scheduling", "second order option greeks",
	"automatic linking of obsidian notes", "customer support chatbot",
];
const results = [];
for (const query of queries) {
	const start = performance.now();
	const matches = await harness.semanticIndex.findHybridSimilarNotes(query, "", 5);
	results.push({ query, ms: performance.now() - start, matches });
}
const start = performance.now();
const scan = await harness.analyzeWholeVault();
const scanMs = performance.now() - start;
const warmStart = performance.now();
await harness.analyzeWholeVault();
const warmScanMs = performance.now() - warmStart;
const report = {
	status: harness.semanticIndex.getStatus(), queries: results,
	scanMs, warmScanMs,
	suggestions: scan.results.flatMap((result) => result.suggestions.map((s) => ({
		source: result.file.path, phrase: s.matchedText, target: s.targetPath,
		type: s.matchType, score: s.confidence, accepted: s.accepted,
	}))),
};
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, status: report.status, scanMs: report.scanMs, warmScanMs,
	suggestions: report.suggestions.length, semantic: report.suggestions.filter((s) => s.type === "semantic").length,
	queries: results.map((r) => ({ query: r.query, top: r.matches[0]?.targetTitle, score: r.matches[0]?.score })),
}, null, 2));
