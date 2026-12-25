export interface RelevancePair {
	query: string;
	passage: string;
}

export const RELEVANCE_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2";
type ScorePairs = (pairs: RelevancePair[]) => Promise<number[]>;

export class LocalRelevanceReranker {
	private scorer: Promise<ScorePairs> | null = null;
	private queue: Promise<void> = Promise.resolve();
	private failedUntil = 0;
	private failure: unknown;

	async score(pairs: RelevancePair[]): Promise<number[]> {
		if (!pairs.length) return [];
		const work = this.queue.then(async () => {
			if (Date.now() < this.failedUntil) throw this.failure;
			if (!this.scorer) {
				this.scorer = timed(loadScorer(), 180_000, "Local relevance model download timed out. Retry the scan after checking your connection.")
					.catch((error: unknown) => {
						this.failure = error;
						this.failedUntil = Date.now() + 30_000;
						this.scorer = null;
						throw error;
					});
			}
			const scorer = await this.scorer;
			const results: number[] = [];
			for (let i = 0; i < pairs.length; i += 8) {
				const batch = pairs.slice(i, i + 8);
				const scores = await timed(scorer(batch), 30_000, "Local relevance scoring timed out. Retry with a smaller selection.");
				if (scores.length !== batch.length || !scores.every(Number.isFinite)) {
					throw new Error("The relevance model returned invalid scores.");
				}
				results.push(...scores);
			}
			return results;
		}).catch((error: unknown) => {
			// A failed runtime must not retry once for every queued vault candidate.
			if (Date.now() >= this.failedUntil) {
				this.failure = error;
				this.failedUntil = Date.now() + 30_000;
			}
			throw error;
		});
		this.queue = work.then(() => undefined, () => undefined);
		return work;
	}

	dispose(): void {
		this.scorer = null;
		this.failedUntil = 0;
		this.failure = undefined;
	}
}

async function loadScorer(): Promise<ScorePairs> {
	const { AutoTokenizer, AutoModelForSequenceClassification } = await import("@huggingface/transformers");
	const tokenizer = await AutoTokenizer.from_pretrained(RELEVANCE_MODEL);
	const model = await AutoModelForSequenceClassification.from_pretrained(RELEVANCE_MODEL, {
		dtype: "q8", device: typeof window === "undefined" ? "cpu" : "wasm",
	});
	return async (pairs) => {
		const output: unknown = await model(tokenizer(pairs.map(p => p.query), {
			text_pair: pairs.map(p => p.passage), padding: true, truncation: true, max_length: 512,
		}));
		if (!output || typeof output !== "object" || !("logits" in output)) throw new Error("Missing relevance logits.");
		const logits = output.logits;
		if (!logits || typeof logits !== "object" || !("tolist" in logits) || typeof logits.tolist !== "function") {
			throw new Error("Invalid relevance output.");
		}
		const rows: unknown = (logits as { tolist: () => unknown }).tolist();
		if (!Array.isArray(rows) || !rows.every((row: unknown) => Array.isArray(row) && row.length === 1 && typeof row[0] === "number")) {
			throw new Error("Invalid relevance score shape.");
		}
		return (rows as number[][]).map(row => row[0] ?? NaN);
	};
}

function timed<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
	const timerHost = typeof window !== "undefined" ? window : globalThis;
	let timer: ReturnType<typeof globalThis.setTimeout>;
	const timeout = new Promise<never>((_, reject) => { timer = timerHost.setTimeout(() => reject(new Error(message)), ms); });
	return Promise.race([work, timeout]).finally(() => timerHost.clearTimeout(timer));
}
