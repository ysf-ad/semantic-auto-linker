export interface EmbeddedPassage {
	text: string;
	embedding: number[];
}

export function splitEmbeddingPassages(source: string, size = 1000): string[] {
	const newline = source.indexOf("\n");
	const title = newline < 0 ? "" : source.slice(0, newline);
	const body = newline < 0 ? source : source.slice(newline + 1).trim();
	if (source.length <= size || !body) return [source];
	const passages: string[] = [];
	let start = 0;
	while (start < body.length) {
		let end = Math.min(body.length, start + size);
		if (end < body.length) {
			const boundary = body.lastIndexOf(" ", end);
			if (boundary > start + size / 2) end = boundary;
		}
		passages.push(`${title}\n${body.slice(start, end).trim()}`);
		if (end === body.length) break;
		// Overlap keeps a sentence spanning a chunk boundary discoverable.
		const overlapBoundary = body.indexOf(" ", end - 120);
		start = overlapBoundary >= 0 && overlapBoundary < end ? overlapBoundary + 1 : end - 120;
	}
	return passages;
}

export function meanEmbedding(vectors: number[][]): number[] {
	const mean = new Array<number>(vectors[0]?.length ?? 0).fill(0);
	for (const vector of vectors) {
		for (let i = 0; i < mean.length; i++) mean[i] = (mean[i] ?? 0) + (vector[i] ?? 0);
	}
	const norm = Math.sqrt(mean.reduce((sum, value) => sum + value * value, 0));
	return norm ? mean.map((value) => value / norm) : mean;
}
