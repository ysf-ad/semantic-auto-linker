import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { LocalRelevanceReranker } = await createJiti(import.meta.url).import("../src/relevance-reranker.ts");

// Independent synthetic probes, not a substitute for labeled vault evaluation.
const cases = [
	["database transaction isolation", "Transaction isolation prevents concurrent database operations from interfering with one another.", "Remote island communities need reliable ferry transport."],
	["gradient descent optimization", "Gradient descent updates model parameters in the direction opposite the loss gradient to reduce prediction error.", "A hiking route descends steeply from the mountain summit."],
	["covalent chemical bonds", "A covalent bond forms when atoms share pairs of electrons.", "Government bonds pay interest to investors over time."],
	["TCP network congestion", "TCP congestion control reduces the sender's transmission rate when network packets are lost.", "Professional networking events help graduates meet employers."],
	["binary tree rotations", "An AVL binary search tree uses left and right rotations to maintain balanced subtree heights.", "Rotating a photograph corrects its camera orientation."],
	["rotating images", "An image rotation applies a geometric transformation to pixels around a chosen center.", "AVL search trees use rotations to rebalance nodes after insertion."],
	["sorting algorithms", "Bubble sort swaps adjacent elements. Merge sort recursively sorts halves and merges them. Both arrange array elements in order.", "An online product search engine retrieves relevant products from a text query."],
	["semantic note linking", "The note-linking plugin uses embeddings to suggest related notes and insert reviewed wiki-links.", "The command-line tool can open a file and print its metadata."],
	["bread fermentation", "Yeast ferments sugars in bread dough, releasing carbon dioxide that makes the dough rise.", "The radar scheduler allocates tracking tasks using reinforcement learning."],
	["electric flux", "Electric flux measures the electric field passing through a surface and is related to enclosed charge by Gauss's law.", "A software learning plan lists programming courses and interview practice."],
];

test("local cross-encoder ranks independently written topical positives above distractors", { timeout: 240000 }, async () => {
	const reranker = new LocalRelevanceReranker();
	const pairs = cases.flatMap(([query, positive, negative]) => [{ query, passage: positive }, { query, passage: negative }]);
	const scores = await reranker.score(pairs);
	const cutoffMisses = [];
	for (let i = 0; i < cases.length; i++) {
		const positive = scores[i * 2], negative = scores[i * 2 + 1];
		console.log(JSON.stringify({ query: cases[i][0], positive, negative }));
		assert.ok(positive > negative + 3, `Wrong ordering for ${cases[i][0]}: ${positive}, ${negative}`);
		assert.ok(negative < 0, `Distractor survived the relevance cutoff: ${cases[i][0]}`);
		if (positive < 0) cutoffMisses.push(cases[i][0]);
	}
	// Ranking and acceptance calibration are different: report rather than hide recall losses.
	console.log(JSON.stringify({ retainedPositiveCount: cases.length - cutoffMisses.length, total: cases.length, cutoffMisses }));
});
