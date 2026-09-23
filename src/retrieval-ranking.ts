import MiniSearch from "minisearch";
import type { SemanticNoteRecord } from "./types";
import { normalizeText, tokenize } from "./text-utils";

export class LexicalRetrieval {
	private index = new MiniSearch({
		idField: "path",
		fields: ["title", "aliases", "summary"],
		tokenize,
		searchOptions: { boost: { title: 2, aliases: 2 }, prefix: false, fuzzy: false },
	});

	rebuild(records: SemanticNoteRecord[]): void {
		this.index.removeAll();
		this.index.addAll(records.map((record) => ({ ...record, aliases: record.aliases.join(" "), summary: record.sourceText || record.summary })));
	}

	remove(path: string): void {
		if (this.index.has(path)) this.index.discard(path);
	}

	search(query: string, allowed?: Set<string>): Array<{ path: string; score: number }> {
		return this.index.search(query, {
			filter: allowed ? (result) => allowed.has(String(result.id)) : undefined,
		}).map((result) => ({ path: String(result.id), score: result.score }));
	}
}

// Rank fusion is for candidate ordering only. It is not a probability or cosine score.
export function reciprocalRankFusion(lists: string[][]): Map<string, number> {
	const scores = new Map<string, number>();
	for (const list of lists) {
		[...new Set(list)].forEach((path, rank) => {
			scores.set(path, (scores.get(path) ?? 0) + 1 / (60 + rank + 1));
		});
	}
	return scores;
}

export function hasExplicitLabel(query: string, record: SemanticNoteRecord): boolean {
	const normalized = normalizeText(query);
	return [record.title, ...record.aliases].some((label) => normalizeText(label) === normalized);
}
