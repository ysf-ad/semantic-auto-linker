import { build } from "esbuild";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { transformersBrowserPlugin } from "../build-transformers.mjs";
import assert from "node:assert/strict";

const { chromium } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : "playwright");
const bundle = await build({
	stdin: {
		contents: `import { SemanticProviderRegistry } from './src/semantic-provider';
		globalThis.runEmbeddingSmoke = async () => {
			const p = new SemanticProviderRegistry().getById('transformers');
			const vectors = await p.embedBatch(['a dog running outside', 'an animal runs outdoors', 'database transaction isolation'], {
				semanticTransformersModel: 'Xenova/all-MiniLM-L6-v2', semanticTransformersDevice: 'cpu'
			});
			const relevance = await p.rerank([
				{query:'database transactions',passage:'Database transactions use isolation and atomicity to keep concurrent updates consistent.'},
				{query:'database transactions',passage:'The baking recipe uses flour and warm water.'}
			]);
			return {vectors,relevance};
		};`,
		resolveDir: process.cwd(), loader: "ts",
	},
	bundle: true, write: false, format: "iife", platform: "browser",
	plugins: [transformersBrowserPlugin, {
		name: "obsidian-stub",
		setup(b) {
			b.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub" }));
			b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const requestUrl = () => { throw Error('Unexpected Obsidian network request'); };" }));
		},
	}],
});
const server = createServer((req, res) => {
	res.setHeader("Content-Type", req.url === "/bundle.js" ? "text/javascript" : "text/html");
	res.end(req.url === "/bundle.js" ? bundle.outputFiles[0].text : '<script>window.process={release:{name:"node"},platform:"win32",versions:{node:"22"}};</script><script src="/bundle.js"></script>');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
	browser = await chromium.launch({ headless: true });
	const page = await browser.newPage();
	page.on("pageerror", (error) => console.error(error.message));
	await page.goto(`http://127.0.0.1:${server.address().port}`);
	const { vectors, relevance } = await page.evaluate(() => globalThis.runEmbeddingSmoke());
	assert.equal(vectors.length, 3);
	assert.equal(vectors[0].length, 384);
	const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
	const related = dot(vectors[0], vectors[1]), unrelated = dot(vectors[0], vectors[2]);
	assert.ok(related > unrelated + 0.2, `related=${related}, unrelated=${unrelated}`);
	assert.ok(relevance[0] > 0 && relevance[1] < 0, `relevance=${relevance}`);
	console.log(JSON.stringify({ backend: "browser WASM with Electron process present", dimensions: 384, related, unrelated, relevance }));
} finally {
	await browser?.close();
	await new Promise((resolve) => server.close(resolve));
}
