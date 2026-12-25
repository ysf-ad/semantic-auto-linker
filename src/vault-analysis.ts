import type {
	AnalysisResult,
	GraphEdge,
	GraphNode,
	NoteRecord,
	VaultAnalysisRunProgress,
	VaultAnalysisResult,
	VaultGraphMetrics,
	VaultGraphPreview,
} from "./types";
import type { SemanticAutoLinkerSettings } from "./types";
import { analyzeNoteContent, buildAnalysisMatchingContext, collectSemanticQueryCandidatesForSource } from "./matcher";
import type { SemanticIndex } from "./semantic-index";
import { VaultIndex } from "./vault-index";

const WIKILINK_REGEX = /\[\[([^[\]|#]+)(?:#[^[\]|]+)?(?:\|[^[\]]+)?]]/g;
const MAX_WHOLE_VAULT_SOURCE_BYTES = 512 * 1024;
const VAULT_READ_TIMEOUT_MS = 1_500;

export async function analyzeEntireVault(
	index: VaultIndex,
	settings: SemanticAutoLinkerSettings,
	semanticIndex: SemanticIndex,
	readFile: (record: NoteRecord) => Promise<string>,
	onProgress?: (progress: VaultAnalysisRunProgress) => void | Promise<void>,
	signal?: AbortSignal,
): Promise<VaultAnalysisResult> {
	throwIfAborted(signal);
	const records = index.getAll();
	const sourceRecords = records.filter(isWholeVaultSourceCandidate);
	const providerId = settings.semanticMode ? semanticIndex.getStatus().providerId : "none";
	await emitProgress(onProgress, {
		stage: "reading",
		current: 0,
		total: sourceRecords.length,
		message: `Reading ${sourceRecords.length} note${sourceRecords.length === 1 ? "" : "s"}...`,
	});
	let readCount = 0;
	let lastReadProgressAt = 0;
	const sourceResults = await mapWithConcurrency(sourceRecords, getReadConcurrency(sourceRecords.length), async (record) => {
		throwIfAborted(signal);
		const source = await readFileWithTimeout(readFile, record);
		return source === null ? null : { record, source };
	}, async () => {
		throwIfAborted(signal);
		readCount += 1;
		if (shouldEmitProgress(readCount, sourceRecords.length, lastReadProgressAt, 150)) {
			lastReadProgressAt = Date.now();
			await emitProgress(onProgress, {
				stage: "reading",
				current: readCount,
				total: sourceRecords.length,
				message: `Read ${readCount}/${sourceRecords.length} note${sourceRecords.length === 1 ? "" : "s"}.`,
			});
		}
		if (readCount % 50 === 0) {
			await yieldToUi();
		}
	});
	const sources = sourceResults.filter((entry): entry is { record: NoteRecord; source: string } => entry !== null);
	const sourcesByPath: Record<string, string> = {};
	for (const entry of sources) {
		sourcesByPath[entry.record.path] = entry.source;
	}

	const analysisResult: VaultAnalysisResult = {
		results: [],
		totalSuggestions: 0,
		filesWithSuggestions: 0,
		graphMetrics: emptyMetrics(records.length),
		sourcesByPath,
		graphPreview: { nodes: [], edgesBefore: [], edgesAfter: [] },
	};
	recomputeVaultAnalysis(analysisResult, records);
	await emitProgress(onProgress, {
		stage: "reading",
		current: records.length,
		total: records.length,
		message: `Loaded current graph for ${records.length} note${records.length === 1 ? "" : "s"}.`,
		preview: cloneVaultAnalysisForPreview(analysisResult),
	});

	await emitProgress(onProgress, {
		stage: "analyzing",
		current: 0,
		total: sources.length,
		message: `Analyzing ${sources.length} note${sources.length === 1 ? "" : "s"}${sourceRecords.length < records.length ? ` (${records.length - sourceRecords.length} oversized skipped)` : ""}...`,
	});
	let analyzedCount = 0;
	let lastPreviewAt = 0;
	const analysisConcurrency = getAnalysisConcurrency(settings, providerId, records.length);
	const matchingContext = buildAnalysisMatchingContext(index, settings);
	matchingContext.useNoteSemanticCandidates = settings.semanticMode && providerId !== "none";
	if (settings.semanticMode && settings.enableSemanticSuggestions !== false && providerId !== "none") {
		await emitProgress(onProgress, {
			stage: "analyzing", current: 0, total: sources.length,
			message: "Preparing semantic matching. The built-in relevance model may download on first use...",
		});
		await semanticIndex.prepareMatching();
		const prewarmQueries = collectWholeVaultSemanticQueries(sources, settings);
		if (prewarmQueries.length > 0) {
			if (matchingContext.useNoteSemanticCandidates) {
				await semanticIndex.prewarmQueryVectors(prewarmQueries);
			} else {
				await semanticIndex.prewarmSimilarQueries(prewarmQueries, settings.semanticTopK);
			}
		}
	}
	await mapWithConcurrency(sources, analysisConcurrency, async ({ record, source }) => {
		throwIfAborted(signal);
		return await analyzeNoteContent(record, source, index, settings, semanticIndex, undefined, matchingContext);
	}, async (analysis) => {
		throwIfAborted(signal);
		analyzedCount += 1;
			if (analysis.suggestions.length > 0) {
				analysisResult.results.push(analysis);
			}
			const shouldEmitPreview = shouldEmitLivePreview(analyzedCount, sources.length, lastPreviewAt);
			if (shouldEmitPreview) {
				recomputeVaultAnalysis(analysisResult, records);
				lastPreviewAt = Date.now();
			}
			await emitProgress(onProgress, {
				stage: "analyzing",
				current: analyzedCount,
				total: sources.length,
				message: `Analyzed ${analyzedCount}/${sources.length} note${sources.length === 1 ? "" : "s"}.`,
				preview: shouldEmitPreview ? cloneVaultAnalysisForPreview(analysisResult) : undefined,
			});
			if (shouldYieldDuringAnalysis(analyzedCount, sources.length)) {
				await yieldToUi();
			}
		},
	);

	recomputeVaultAnalysis(analysisResult, records);
	await emitProgress(onProgress, {
		stage: "complete",
		current: records.length,
		total: records.length,
		message: `Prepared ${analysisResult.totalSuggestions} accepted suggestion${analysisResult.totalSuggestions === 1 ? "" : "s"} across the vault.`,
		preview: cloneVaultAnalysisForPreview(analysisResult),
	});
	return analysisResult;
}

function collectWholeVaultSemanticQueries(
	sources: Array<{ record: NoteRecord; source: string }>,
	settings: SemanticAutoLinkerSettings,
): string[] {
	const counts = new Map<string, number>();
	const queryLimitPerNote = 6;
	for (const { source } of sources) {
		for (const query of collectSemanticQueryCandidatesForSource(source, settings).slice(0, queryLimitPerNote)) {
			counts.set(query, (counts.get(query) ?? 0) + 1);
		}
	}
	return [...counts.entries()]
		.sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
		.map(([query]) => query);
}

function isWholeVaultSourceCandidate(record: NoteRecord): boolean {
	const size = record.file.stat.size;
	return typeof size !== "number" || size <= MAX_WHOLE_VAULT_SOURCE_BYTES;
}

async function readFileWithTimeout(
	readFile: (record: NoteRecord) => Promise<string>,
	record: NoteRecord,
): Promise<string | null> {
	const timerHost = typeof window !== "undefined" ? window : globalThis;
	let timeoutId: ReturnType<typeof globalThis.setTimeout> | null = null;
	try {
		return await Promise.race([
			readFile(record),
			new Promise<null>((resolve) => {
				timeoutId = timerHost.setTimeout(() => resolve(null), VAULT_READ_TIMEOUT_MS);
			}),
		]);
	} finally {
		if (timeoutId !== null) {
			timerHost.clearTimeout(timeoutId);
		}
	}
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new Error("Whole-vault analysis was cancelled.");
	}
}

function yieldToUi(): Promise<void> {
	return new Promise((resolve) => {
		(typeof window !== "undefined" ? window : globalThis).setTimeout(resolve, 0);
	});
}

function shouldYieldDuringAnalysis(current: number, total: number): boolean {
	return current === total
		|| current <= 3
		|| current % (total >= 2000 ? 20 : 25) === 0;
}

function getReadConcurrency(noteCount: number): number {
	if (noteCount >= 1000) {
		return 16;
	}
	return 8;
}

function getAnalysisConcurrency(settings: SemanticAutoLinkerSettings, providerId: string, noteCount: number): number {
	if (!settings.semanticMode) {
		return noteCount >= 1000 ? 12 : 8;
	}
	if (providerId === "local-fallback") {
		return 10;
	}
	if (providerId === "ollama") {
		return 6;
	}
	return 3;
}

function shouldEmitProgress(current: number, total: number, lastEmittedAt: number, minIntervalMs: number): boolean {
	return current === total
		|| current <= 3
		|| Date.now() - lastEmittedAt >= minIntervalMs;
}

function shouldEmitLivePreview(current: number, total: number, lastPreviewAt: number): boolean {
	const interval = total >= 2000 ? 80 : total >= 750 ? 40 : total >= 250 ? 16 : 4;
	const minIntervalMs = total >= 1000 ? 900 : total >= 250 ? 500 : 250;
	return current === total
		|| current <= 3
		|| (current % interval === 0 && Date.now() - lastPreviewAt >= minIntervalMs);
}

async function mapWithConcurrency<TInput, TOutput>(
	items: TInput[],
	concurrency: number,
	mapper: (item: TInput, index: number) => Promise<TOutput>,
	onResolved?: (item: TOutput, index: number) => void | Promise<void>,
): Promise<TOutput[]> {
	if (items.length === 0) {
		return [];
	}

	const results = new Array<TOutput>(items.length);
	let nextIndex = 0;
	const workerCount = Math.max(1, Math.min(concurrency, items.length));

	const workers = Array.from({ length: workerCount }, async () => {
		while (true) {
			const currentIndex = nextIndex;
			nextIndex += 1;
			if (currentIndex >= items.length) {
				return;
			}
			const item = items[currentIndex];
			if (item === undefined) {
				continue;
			}
			const resolved = await mapper(item, currentIndex);
			results[currentIndex] = resolved;
			await onResolved?.(resolved, currentIndex);
		}
	});

	await Promise.all(workers);
	return results;
}

async function emitProgress(
	onProgress: ((progress: VaultAnalysisRunProgress) => void | Promise<void>) | undefined,
	progress: VaultAnalysisRunProgress,
): Promise<void> {
	if (!onProgress) {
		return;
	}
	await onProgress(progress);
}

export function recomputeVaultAnalysis(analysis: VaultAnalysisResult, records: NoteRecord[]): void {
	analysis.totalSuggestions = analysis.results.reduce(
		(total, result) => total + result.suggestions.filter((suggestion) => suggestion.accepted).length,
		0,
	);
	analysis.filesWithSuggestions = analysis.results.filter((result) =>
		result.suggestions.some((suggestion) => suggestion.accepted),
	).length;
	analysis.graphPreview = buildGraphPreview(records, analysis.results, analysis.sourcesByPath);
	analysis.graphMetrics = computeGraphMetrics(records.length, analysis.graphPreview);
}

function buildGraphPreview(records: NoteRecord[], results: AnalysisResult[], sourcesByPath: Record<string, string>): VaultGraphPreview {
	const linkTargetToPath = new Map<string, string>();
	for (const record of records) {
		linkTargetToPath.set(record.linkTarget, record.path);
		linkTargetToPath.set(record.title, record.path);
	}

	const beforeEdges = new Map<string, GraphEdge>();
	const afterEdges = new Map<string, GraphEdge>();
	const degreeBefore = new Map<string, number>();
	const degreeAfter = new Map<string, number>();

	for (const record of records) {
		const source = sourcesByPath[record.path] ?? "";
		for (const targetPath of extractTargetPaths(source, linkTargetToPath)) {
			const edge = createEdge(record.path, targetPath, false);
			beforeEdges.set(edge.id, edge);
			afterEdges.set(edge.id, edge);
		}
	}

	for (const result of results) {
		for (const suggestion of result.suggestions) {
			if (!suggestion.accepted) {
				continue;
			}
			const edge = createEdge(result.file.path, suggestion.targetPath, true);
			if (!afterEdges.has(edge.id)) {
				afterEdges.set(edge.id, edge);
			}
		}
	}

	for (const edge of beforeEdges.values()) {
		incrementDegree(degreeBefore, edge.source);
		incrementDegree(degreeBefore, edge.target);
	}

	for (const edge of afterEdges.values()) {
		incrementDegree(degreeAfter, edge.source);
		incrementDegree(degreeAfter, edge.target);
	}

	const nodes: GraphNode[] = records
		.map((record) => ({
			id: record.path,
			label: record.title,
			degreeBefore: degreeBefore.get(record.path) ?? 0,
			degreeAfter: degreeAfter.get(record.path) ?? 0,
		}))
		.sort((left, right) => right.degreeAfter - left.degreeAfter || left.label.localeCompare(right.label));

	return {
		nodes,
		edgesBefore: [...beforeEdges.values()],
		edgesAfter: [...afterEdges.values()],
	};
}

function computeGraphMetrics(noteCount: number, preview: VaultGraphPreview): VaultGraphMetrics {
	return {
		noteCount,
		notesWithLinksBefore: preview.nodes.filter((node) => node.degreeBefore > 0).length,
		notesWithLinksAfter: preview.nodes.filter((node) => node.degreeAfter > 0).length,
		existingLinkCount: preview.edgesBefore.length,
		projectedLinkCount: preview.edgesAfter.length,
		projectedAddedLinks: preview.edgesAfter.length - preview.edgesBefore.length,
	};
}

function extractTargetPaths(source: string, linkTargetToPath: Map<string, string>): string[] {
	return Array.from(source.matchAll(WIKILINK_REGEX), (match) => {
		const raw = match[1]?.trim() ?? "";
		return linkTargetToPath.get(raw) ?? "";
	}).filter(Boolean);
}

function createEdge(source: string, target: string, projected: boolean): GraphEdge {
	return {
		id: `${source}=>${target}`,
		source,
		target,
		projected,
	};
}

function incrementDegree(map: Map<string, number>, key: string): void {
	map.set(key, (map.get(key) ?? 0) + 1);
}

function emptyMetrics(noteCount: number): VaultGraphMetrics {
	return {
		noteCount,
		notesWithLinksBefore: 0,
		notesWithLinksAfter: 0,
		existingLinkCount: 0,
		projectedLinkCount: 0,
		projectedAddedLinks: 0,
	};
}

function cloneVaultAnalysisForPreview(analysis: VaultAnalysisResult): VaultAnalysisResult {
	return {
		results: analysis.results,
		totalSuggestions: analysis.totalSuggestions,
		filesWithSuggestions: analysis.filesWithSuggestions,
		graphMetrics: { ...analysis.graphMetrics },
		sourcesByPath: analysis.sourcesByPath,
		graphPreview: {
			nodes: analysis.graphPreview.nodes.map((node) => ({ ...node })),
			edgesBefore: analysis.graphPreview.edgesBefore.map((edge) => ({ ...edge })),
			edgesAfter: analysis.graphPreview.edgesAfter.map((edge) => ({ ...edge })),
		},
	};
}
