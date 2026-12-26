import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// Minimal browser globals for importing Obsidian UI modules in Node
globalThis.window = globalThis;
globalThis.innerWidth = 1280;
globalThis.innerHeight = 720;
const headEl = { appendChild: () => {}, insertBefore: () => {}, firstChild: null };
globalThis.document = {
	head: headEl,
	createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, getContext: () => null, addEventListener: () => {} }),
	createElementNS: () => ({ style: {}, getContext: () => null }),
	createTextNode: () => ({}),
	getElementsByTagName: () => [headEl],
};
globalThis.self = globalThis;

class MockViewRegistry {
	constructor() {
		this.viewByType = Object.create(null);
	}
	registerView(type, creator) {
		if (Object.prototype.hasOwnProperty.call(this.viewByType, type)) {
			throw new Error(`Attempting to register an existing view type "${type}"`);
		}
		this.viewByType[type] = creator;
	}
	unregisterView(type) {
		delete this.viewByType[type];
	}
}

class MockPlugin {
	constructor(app, loadDataImpl) {
		this.app = app;
		this._loadDataImpl = loadDataImpl;
		this._cleanups = [];
		this._loaded = false;
	}
	async load() {
		if (!this._loaded) {
			this._loaded = true;
			await this.onload();
		}
	}
	unload() {
		if (this._loaded) {
			this._loaded = false;
			this.onunload();
			while (this._cleanups.length) {
				const fn = this._cleanups.pop();
				fn();
			}
		}
	}
	register(fn) {
		this._cleanups.push(fn);
	}
	registerView(type, creator) {
		this.app.viewRegistry.registerView(type, creator);
		this.register(() => this.app.viewRegistry.unregisterView(type));
	}
	registerEvent(ref) {
		this.register(() => {});
		return ref;
	}
	addRibbonIcon() {}
	addSettingTab() {}
	addCommand() {}
	async loadData() {
		return await this._loadDataImpl();
	}
	async saveData() {}
}

class MockModal {
	constructor(app) {
		this.app = app;
		this.contentEl = { empty() {} };
		this.titleEl = { setText() {} };
	}
	close() {
		this.onClose();
	}
	onClose() {}
}

const mockObsidianPath = path.resolve("tests/.mock-obsidian-runtime.mjs");
fs.writeFileSync(
	mockObsidianPath,
	`const m = globalThis.__SAL_MOCK_OBSIDIAN__;
export const Plugin = m.Plugin;
export const ItemView = m.ItemView;
export const Modal = m.Modal;
export const PluginSettingTab = m.PluginSettingTab;
export const MarkdownView = m.MarkdownView;
export const TFile = m.TFile;
export const Notice = m.Notice;
export const Setting = m.Setting;
export const DropdownComponent = m.DropdownComponent;
export const TextComponent = m.TextComponent;
export const Vault = m.Vault;
export const WorkspaceLeaf = m.WorkspaceLeaf;
export const Editor = m.Editor;
export const setIcon = m.setIcon;
export const requestUrl = m.requestUrl;
`,
	"utf8",
);

globalThis.__SAL_MOCK_OBSIDIAN__ = {
	Plugin: MockPlugin,
	ItemView: class {},
	Modal: MockModal,
	PluginSettingTab: class {},
	MarkdownView: class {},
	TFile: class {},
	Notice: class { constructor() {} },
	Setting: class {},
	DropdownComponent: class {},
	TextComponent: class {},
	Vault: class {},
	WorkspaceLeaf: class {},
	Editor: class {},
	setIcon() {},
	requestUrl: async () => ({ status: 200, json: {} }),
};

const jiti = createJiti(import.meta.url, {
	alias: { obsidian: mockObsidianPath },
});

const { default: SemanticAutoLinkerPlugin, migrateLoadedSettings, cloneDefaultSettings } = await jiti.import("../src/main.ts");
const { getProtectedRanges } = await jiti.import("../src/protected-ranges.ts");
const { upsertSeeAlsoSection } = await jiti.import("../src/footer.ts");
const { VaultLinkModeModal } = await jiti.import("../src/review-modal.ts");
const { SemanticIndex } = await jiti.import("../src/semantic-index.ts");
const { DEFAULT_SETTINGS } = await jiti.import("../src/settings.ts");
const { VaultIndex } = await jiti.import("../src/vault-index.ts");
const { buildReplacement } = await jiti.import("../src/matcher.ts");
const { buildNeighborLinks } = await jiti.import("../src/embedding-explorer-modal.ts");
const { analyzeEntireVault } = await jiti.import("../src/vault-analysis.ts");

test.after(() => {
	fs.rmSync(mockObsidianPath, { force: true });
});

function makeApp(viewRegistry) {
	return {
		viewRegistry,
		vault: {
			on: () => ({}),
			getMarkdownFiles: () => [],
			getAbstractFileByPath: () => null,
			read: async () => "",
			cachedRead: async () => "",
		},
		metadataCache: { getFileCache: () => null },
		workspace: {
			on: () => ({}),
			onLayoutReady: () => {},
			getLeavesOfType: () => [],
			getActiveFile: () => null,
			getActiveViewOfType: () => null,
		},
	};
}

test("unloading during async loadPluginData does not leak view registration or block reload", async () => {
	const viewRegistry = new MockViewRegistry();
	let resolveSlowLoad;
	const slowLoadData = () => new Promise((resolve) => { resolveSlowLoad = resolve; });

	const plugin1 = new SemanticAutoLinkerPlugin(makeApp(viewRegistry), slowLoadData);
	const load1 = plugin1.load();
	// View must already be registered synchronously before loadData resolves
	assert.deepEqual(Object.keys(viewRegistry.viewByType), ["semantic-auto-linker-view"]);

	// Unload while loadData is still pending
	plugin1.unload();
	assert.deepEqual(Object.keys(viewRegistry.viewByType), []);

	// Pending loadData resolves on the already-unloaded instance
	resolveSlowLoad({});
	await load1;
	assert.deepEqual(Object.keys(viewRegistry.viewByType), []);

	// Next load succeeds cleanly without "Attempting to register an existing view type"
	const plugin2 = new SemanticAutoLinkerPlugin(makeApp(viewRegistry), async () => ({}));
	await plugin2.load();
	assert.deepEqual(Object.keys(viewRegistry.viewByType), ["semantic-auto-linker-view"]);
	plugin2.unload();
	assert.deepEqual(Object.keys(viewRegistry.viewByType), []);
});

test("VaultLinkModeModal resolves null when dismissed via close/Escape", async () => {
	const choice = await new Promise((resolve) => {
		const modal = new VaultLinkModeModal(
			{},
			{ enableExactMatching: true, enableSemanticSuggestions: true },
			null,
			resolve,
		);
		modal.close();
	});
	assert.equal(choice, null);
});

test("getProtectedRanges preserves exact CRLF heading offsets, ignores hashtags, and handles nested fences", () => {
	const crlf = "First line\r\n## Heading One\r\n#tag-not-heading body\r\n   ### Indented Heading\r\n";
	const ranges = getProtectedRanges(crlf, true);
	const covered = ranges.map((r) => crlf.slice(r.start, r.end));
	assert.deepEqual(covered, ["## Heading One", "   ### Indented Heading"]);

	const fenced = "Before\n````md\n```js\ncode\n```\nstill inside\n````\nAfter";
	const fenceRanges = getProtectedRanges(fenced, true);
	assert.equal(fenceRanges.length, 1);
	assert.equal(fenced.slice(fenceRanges[0].start, fenceRanges[0].end), "````md\n```js\ncode\n```\nstill inside\n````");
});

test("upsertSeeAlsoSection updates existing footer cleanly on CRLF files", () => {
	const source = "Intro line\r\n\r\n## See also\r\n- [[Old]]\r\n\r\n## Next\r\nBody\r\n";
	const updated = upsertSeeAlsoSection(
		source,
		[{ targetPath: "New.md", targetTitle: "New", targetLink: "New", reason: "test", score: 1 }],
		{ ...DEFAULT_SETTINGS, seeAlsoHeading: "See also" },
	);
	assert.equal(updated, "Intro line\r\n\r\n## See also\r\n- [[New]]\r\n\r\n## Next\r\nBody\r\n");
});

test("migrateLoadedSettings preserves explicit semanticMode=false and clones default arrays", () => {
	const { settings } = migrateLoadedSettings({ semanticMode: false });
	assert.equal(settings.semanticMode, false);
	const a = cloneDefaultSettings();
	const b = cloneDefaultSettings();
	a.excludedFolders.push("Archive");
	assert.equal(b.excludedFolders.length, 0);
	assert.notEqual(a.ignoredMatchTerms, a.genericTargetTerms);
});

test("hydrateFromCache does not claim provider is available when cache is empty", async () => {
	const note = {
		file: { path: "Note.md", basename: "Note", stat: { mtime: 100, size: 10 } },
		path: "Note.md",
		linkTarget: "Note",
		title: "Note",
		aliases: [],
		normalizedTitle: "note",
		titleTokens: ["note"],
		lookupKeys: ["note"],
		tags: [],
	};
	const vaultIndex = { getAll: () => [note], size: 1 };
	const provider = {
		id: "transformers",
		label: "Test",
		getModelId: () => "test-model",
		checkAvailability: async () => ({ available: true, reason: null }),
		embed: async () => [1, 0],
	};
	const registry = { getById: () => provider, dispose() {} };
	const index = new SemanticIndex({ vault: {} }, vaultIndex, registry, cloneDefaultSettings(), {});
	await index.hydrateFromCache();
	assert.equal(index.getStatus().available, false);
});

test("production bundle contains at most one Three.js instance check", () => {
	const bundlePath = path.resolve("main.js");
	if (!fs.existsSync(bundlePath)) {
		return;
	}
	const bundle = fs.readFileSync(bundlePath, "utf8");
	const matches = bundle.match(/Multiple instances of Three\.js/g) ?? [];
	assert.ok(matches.length <= 1, `Expected <= 1 Three.js instance in main.js, found ${matches.length}`);
});

test("UUID-named notes with frontmatter.title resolve human title and emit safe piped wikilinks", async () => {
	const uuidFile = { path: "notes/550e8400-e29b-41d4-a716-446655440000.md", basename: "550e8400-e29b-41d4-a716-446655440000", stat: { mtime: 100, size: 50 } };
	const app = {
		vault: { getMarkdownFiles: () => [uuidFile] },
		metadataCache: {
			getFileCache: () => ({ frontmatter: { title: "Graph Algorithms" } }),
		},
	};
	const vaultIndex = new VaultIndex(app, cloneDefaultSettings());
	await vaultIndex.rebuild();
	const record = vaultIndex.getByPath(uuidFile.path);
	assert.equal(record?.title, "Graph Algorithms");
	assert.equal(
		buildReplacement(record.linkTarget, record.title, "Graph Algorithms"),
		"[[notes/550e8400-e29b-41d4-a716-446655440000|Graph Algorithms]]",
	);
	assert.equal(
		buildReplacement("Research/Graph Algorithms", "Graph Algorithms", "Graph Algorithms"),
		"[[Graph Algorithms]]",
	);
});

test("large 9k-note vault hydrates lazily and projects 3D PCA + neighbor links without freezing", async () => {
	const noteCount = 9000;
	const dim = 384;
	const notes = new Array(noteCount);
	const cache = Object.create(null);
	const baseVec = new Array(dim);
	for (let j = 0; j < dim; j += 1) {
		baseVec[j] = Math.cos(j * 0.17) * 0.25;
	}
	for (let i = 0; i < noteCount; i += 1) {
		const folder = `Folder${i % 6}`;
		const p = `${folder}/uuid-${i}.md`;
		notes[i] = {
			file: { path: p, basename: `uuid-${i}`, stat: { mtime: 1000, size: 200 } },
			path: p,
			linkTarget: p.replace(/\.md$/, ""),
			title: `Note Title ${i}`,
			aliases: [],
			normalizedTitle: `note title ${i}`,
			titleTokens: ["note", "title", String(i)],
			lookupKeys: [`note title ${i}`],
			tags: [],
		};
		const emb = baseVec.slice();
		emb[i % dim] += 0.5;
		emb[(i * 7) % dim] -= 0.3;
		cache[p] = {
			path: p,
			providerId: "transformers",
			modelId: "test-384",
			mtime: 1000,
			sourceText: `Note Title ${i}\nBody`,
			summary: "Body",
			embedding: emb,
			updatedAt: 1000,
		};
	}

	const vaultIndex = { getAll: () => notes, size: noteCount };
	const provider = {
		id: "transformers",
		label: "Test",
		getModelId: () => "test-384",
		checkAvailability: async () => ({ available: true, reason: null }),
		embed: async () => baseVec,
	};
	const registry = { getById: () => provider, dispose() {} };
	const index = new SemanticIndex({ vault: {} }, vaultIndex, registry, cloneDefaultSettings(), cache);

	const hydrateStart = performance.now();
	await index.hydrateFromCache();
	const hydrateMs = performance.now() - hydrateStart;
	assert.ok(hydrateMs < 1500, `Expected lazy 9k hydrateFromCache < 1500ms, got ${hydrateMs.toFixed(1)}ms`);
	assert.equal(index.getProjectableNoteCount(), noteCount);
	assert.equal(index.getProjectionRegions().length, 6);

	const pcaStart = performance.now();
	const allPoints = await index.buildProjection(3, "notes");
	const pcaMs = performance.now() - pcaStart;
	assert.equal(allPoints.length, noteCount);
	assert.ok(pcaMs < 3000, `Expected full 9k 3D PCA < 3000ms, got ${pcaMs.toFixed(1)}ms`);

	const cachedStart = performance.now();
	const sampledPoints = await index.buildProjection(3, "notes", { maxPoints: 1500 });
	const cachedMs = performance.now() - cachedStart;
	assert.equal(sampledPoints.length, 1500);
	assert.ok(cachedMs < 50, `Expected cached projection slice < 50ms, got ${cachedMs.toFixed(1)}ms`);

	const neighborhood = index.getSemanticNeighborhoodPaths("Folder0/uuid-0.md", 400);
	assert.equal(neighborhood.size, 401);
	assert.ok(neighborhood.has("Folder0/uuid-0.md"));

	const linkStart = performance.now();
	const links = buildNeighborLinks(sampledPoints, 3);
	const linkMs = performance.now() - linkStart;
	assert.ok(links.length > 0);
	assert.ok(linkMs < 1000, `Expected 1500-point buildNeighborLinks < 1000ms, got ${linkMs.toFixed(1)}ms`);

	const folderPoints = await index.buildProjection(3, "notes", { maxPoints: 1500, region: "Folder0" });
	assert.equal(folderPoints.length, 1500);
	assert.ok(folderPoints.every((point) => point.region === "Folder0"));
});

test("analyzeEntireVault respects AbortSignal cancellation", async () => {
	const controller = new AbortController();
	controller.abort();
	const vaultIndex = { getAll: () => [], size: 0 };
	await assert.rejects(
		() => analyzeEntireVault(vaultIndex, cloneDefaultSettings(), { getStatus: () => ({ providerId: "none" }) }, async () => "", undefined, controller.signal),
		/cancelled/i,
	);
});
