import fs from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { AutoTokenizer, AutoModelForSequenceClassification, pipeline } from "@huggingface/transformers";

// Private audit inputs and output stay outside version control; inference is local.
const [reportPath = "temp-sample/retrieval-final.json", output = "temp-sample/reranker-experiment.json", modelId = "Xenova/ms-marco-MiniLM-L-6-v2"] = process.argv.slice(2);
const report = JSON.parse(await fs.readFile(reportPath, "utf8"));
const cache = JSON.parse(await fs.readFile(`${reportPath}.cache.json`, "utf8"));
const tokenizer = await AutoTokenizer.from_pretrained(modelId);
const model = await AutoModelForSequenceClassification.from_pretrained(modelId, { dtype: "q8", device: "cpu" });
const embed = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8", device: "cpu" });
function cosine(a, b) {
	let dot = 0, aa = 0, bb = 0;
	for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
	return dot / Math.sqrt(aa * bb);
}
const pairs = report.suggestions.filter(s => s.type === "semantic").map(s => {
	const source = cache[s.source]?.sourceText ?? "";
	const at = source.toLowerCase().indexOf(s.phrase.toLowerCase());
	return { ...s, query: s.phrase, context: at >= 0 ? source.slice(Math.max(0, at - 120), at + s.phrase.length + 120) : s.phrase };
});
for (const q of report.queries) for (const m of q.matches.slice(0, 2)) pairs.push({ query: q.query, context: q.query, target: m.targetPath, type: "discovery" });
const start = performance.now();
for (const pair of pairs) {
	const record = cache[pair.target];
	const queryVector = (await embed(pair.query, { pooling: "mean", normalize: true })).tolist()[0];
	const labels = [pair.target.split("/").pop().replace(/\.md$/, ""), ...(record.aliases ?? [])];
	const labelVectors = (await embed(labels, { pooling: "mean", normalize: true })).tolist();
	pair.labelCosine = Math.max(...labelVectors.map(v => cosine(queryVector, v)));
	const passages = record.passages ?? [{ text: record.sourceText, embedding: record.embedding }];
	const selected = [...passages].sort((a, b) => cosine(queryVector, b.embedding) - cosine(queryVector, a.embedding)).slice(0, 3);
	const inputs = tokenizer(selected.flatMap(() => [pair.query, `${pair.query}\n${pair.context}`]), { text_pair: selected.flatMap(p => [p.text, p.text]), padding: true, truncation: true });
	const result = await model(inputs);
	const scores = result.logits.tolist().map(row => row[0]);
	pair.phraseLogit = Math.max(...scores.filter((_, i) => i % 2 === 0));
	pair.contextLogit = Math.max(...scores.filter((_, i) => i % 2 === 1));
	pair.passage = selected.map(p => p.text).join("\n---\n");
	console.log(JSON.stringify({ query: pair.query, target: pair.target, phrase: pair.phraseLogit, context: pair.contextLogit, label: pair.labelCosine }));
}
await fs.writeFile(output, JSON.stringify({ modelId, elapsedMs: performance.now() - start, pairs }, null, 2));
await model.dispose();
await embed.dispose();
