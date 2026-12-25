import { App, DropdownComponent, PluginSettingTab, Setting, TextComponent } from "obsidian";
import type SemanticAutoLinkerPlugin from "./main";
import type { SemanticAutoLinkerSettings, SemanticProviderModel } from "./types";
import { formatMultilineSetting, splitMultilineSetting } from "./text-utils";

export const DEFAULT_STRUCTURAL_TARGET_PATTERNS = [
	"_Index*",
	"_index_*",
	"*/*_index_*",
	"Index_*",
	"Notes @??-??-??",
	"????-??-??*",
	"lecture ????-??-??*",
	"Untitled*",
	"COMPILED NOTES*",
	"*lecture notes*",
	"templates/*",
];

export const DEFAULT_EXCLUDED_TARGET_PATTERNS = [
	"_Index*",
	"_index_*",
	"*/*_index_*",
];

export const DEFAULT_GENERIC_TARGET_TERMS = [
	"file",
	"note",
	"page",
	"document",
	"item",
	"thing",
	"question",
	"answer",
	"look",
	"text",
	"textbook",
	"texbook",
	"lecture",
	"template",
	"source",
	"reference",
	"index",
	"map",
	"list",
];

export const DEFAULT_SETTINGS: SemanticAutoLinkerSettings = {
	firstOccurrenceOnly: true,
	maxLinksPerNote: 12,
	excludedFolders: [],
	excludedFiles: [],
	excludedTargetFiles: [],
	excludedTargetPatterns: DEFAULT_EXCLUDED_TARGET_PATTERNS,
	ignoredMatchTerms: DEFAULT_GENERIC_TARGET_TERMS,
	genericTargetTerms: DEFAULT_GENERIC_TARGET_TERMS,
	skipStructuralTargets: true,
	structuralTargetPatterns: DEFAULT_STRUCTURAL_TARGET_PATTERNS,
	enableExactMatching: true,
	enableAliasMatching: true,
	enableSemanticSuggestions: true,
	skipHeadings: true,
	seeAlsoHeading: "See also",
	seeAlsoCount: 5,
	semanticMode: true,
	semanticProviderId: "transformers",
	semanticTopK: 8,
	semanticSummaryLength: 280,
	semanticTransformersModel: "Xenova/all-MiniLM-L6-v2",
	semanticTransformersDevice: "auto",
	semanticOllamaBaseUrl: "http://127.0.0.1:11434",
	semanticOllamaModel: "embeddinggemma",
	semanticProjectionMetric: "cosine",
	semanticExplorerLabelDistance: 620,
	semanticDisplayThreshold: 0.3,
	semanticAcceptanceThreshold: 0.6,
	autoRefreshEnabled: true,
	autoRefreshMinutes: 60,
};

export class SemanticAutoLinkerSettingTab extends PluginSettingTab {
	plugin: SemanticAutoLinkerPlugin;
	private modelRefreshTimeoutHandle: number | null = null;
	private indexRebuildTimeoutHandle: number | null = null;

	constructor(app: App, plugin: SemanticAutoLinkerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	hide(): void {
		this.clearPendingTimers();
	}

	display(): void {
		this.clearPendingTimers();
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("Linking").setHeading();

		new Setting(containerEl)
			.setName("First occurrence only")
			.setDesc("Only insert the first suggested link for each target note in a note.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.firstOccurrenceOnly).onChange(async (value) => {
					this.plugin.settings.firstOccurrenceOnly = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Max links per note")
			.setDesc("Hard cap for applied suggestions in a single note.")
			.addSlider((slider) =>
				slider
					.setLimits(1, 50, 1)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.maxLinksPerNote)
					.onChange(async (value) => {
						this.plugin.settings.maxLinksPerNote = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Suggestion sources")
			.setDesc("Choose which match types can create review suggestions.")
			.addToggle((toggle) =>
				toggle.setTooltip("Exact phrase matches")
					.setValue(this.plugin.settings.enableExactMatching)
					.onChange(async (value) => {
						this.plugin.settings.enableExactMatching = value;
						await this.plugin.saveSettings();
					}),
			)
			.addToggle((toggle) =>
				toggle.setTooltip("AI semantic matches")
					.setValue(this.plugin.settings.enableSemanticSuggestions)
					.onChange(async (value) => {
						this.plugin.settings.enableSemanticSuggestions = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Alias matching")
			.setDesc("Allow frontmatter aliases to participate in exact phrase matching.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.enableAliasMatching).onChange(async (value) => {
					this.plugin.settings.enableAliasMatching = value;
					await this.plugin.saveSettings();
					await this.plugin.rebuildIndex("Updated alias matching");
				}),
			);

		new Setting(containerEl)
			.setName("Skip headings")
			.setDesc("Do not suggest links inside Markdown headings.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.skipHeadings).onChange(async (value) => {
					this.plugin.settings.skipHeadings = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Excluded folders")
			.setDesc("Comma or newline separated paths to skip during indexing and analysis.")
				.addTextArea((text) =>
					text
						.setValue(formatMultilineSetting(this.plugin.settings.excludedFolders))
					.onChange(async (value) => {
						this.plugin.settings.excludedFolders = splitMultilineSetting(value);
						await this.plugin.saveSettings();
						this.scheduleIndexRebuild();
					}),
			);

		new Setting(containerEl)
			.setName("Excluded files")
			.setDesc("Comma or newline separated file paths to skip.")
			.addTextArea((text) =>
				text
					.setPlaceholder("Daily/2026-03-22.md")
					.setValue(formatMultilineSetting(this.plugin.settings.excludedFiles))
					.onChange(async (value) => {
						this.plugin.settings.excludedFiles = splitMultilineSetting(value);
						await this.plugin.saveSettings();
						this.scheduleIndexRebuild();
					}),
			);

		new Setting(containerEl)
			.setName("Excluded match targets")
			.setDesc("File paths that stay in the vault but are never suggested as link targets. You can also add these from review rows.")
			.addTextArea((text) =>
				text
					.setPlaceholder("Files.md")
					.setValue(formatMultilineSetting(this.plugin.settings.excludedTargetFiles ?? []))
					.onChange(async (value) => {
						await this.plugin.updateExcludedTargetFiles(splitMultilineSetting(value));
					}),
			);

		new Setting(containerEl)
			.setName("Excluded target patterns")
			.setDesc("Add title/path wildcard patterns that are never suggested as link targets, such as *_index_*.")
			.addTextArea((text) =>
				text
					.setPlaceholder(DEFAULT_EXCLUDED_TARGET_PATTERNS.join("\n"))
					.setValue(formatMultilineSetting(this.plugin.settings.excludedTargetPatterns ?? DEFAULT_EXCLUDED_TARGET_PATTERNS))
					.onChange(async (value) => {
						this.plugin.settings.excludedTargetPatterns = splitMultilineSetting(value);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Skip structural targets")
			.setDesc("Avoid suggesting navigation, template, dated log, and placeholder notes as link targets. Explicit aliases still opt a note back into matching.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.skipStructuralTargets).onChange(async (value) => {
					this.plugin.settings.skipStructuralTargets = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Ignored match terms")
			.setDesc("Words or phrases in note text that should never be turned into auto-links.")
			.addTextArea((text) =>
				text
					.setPlaceholder(DEFAULT_GENERIC_TARGET_TERMS.join("\n"))
					.setValue(formatMultilineSetting(this.plugin.settings.ignoredMatchTerms ?? DEFAULT_GENERIC_TARGET_TERMS))
					.onChange(async (value) => {
						this.plugin.settings.ignoredMatchTerms = splitMultilineSetting(value);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Generic target terms")
			.setDesc("One-word note titles that should not become broad auto-link targets unless an explicit alias or local context supports them.")
			.addTextArea((text) =>
				text
					.setPlaceholder(DEFAULT_GENERIC_TARGET_TERMS.join("\n"))
					.setValue(formatMultilineSetting(this.plugin.settings.genericTargetTerms ?? DEFAULT_GENERIC_TARGET_TERMS))
					.onChange(async (value) => {
						this.plugin.settings.genericTargetTerms = splitMultilineSetting(value);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Structural target patterns")
			.setDesc("Comma or newline separated title/path patterns skipped as auto-link targets. Use wildcard patterns.")
			.addTextArea((text) =>
				text
					.setPlaceholder(DEFAULT_STRUCTURAL_TARGET_PATTERNS.join("\n"))
					.setValue(formatMultilineSetting(this.plugin.settings.structuralTargetPatterns ?? DEFAULT_STRUCTURAL_TARGET_PATTERNS))
					.onChange(async (value) => {
						this.plugin.settings.structuralTargetPatterns = splitMultilineSetting(value);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
				.setName("Footer heading")
				.setDesc("Heading text used when accepted suggestions are inserted into the footer.")
			.addText((text) =>
				text.setValue(this.plugin.settings.seeAlsoHeading).onChange(async (value) => {
					this.plugin.settings.seeAlsoHeading = value.trim() || DEFAULT_SETTINGS.seeAlsoHeading;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
				.setName("Footer suggestions")
				.setDesc("Maximum accepted suggestions to include when using footer insertion.")
			.addSlider((slider) =>
				slider
					.setLimits(1, 12, 1)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.seeAlsoCount)
					.onChange(async (value) => {
						this.plugin.settings.seeAlsoCount = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Semantic mode")
			.setDesc("Build the semantic index for AI suggestions and explorer views. The default local model downloads automatically and runs on this device.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.semanticMode).onChange(async (value) => {
					this.plugin.settings.semanticMode = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Semantic provider")
			.setDesc("Embedding backend used for the semantic note index. Local model is the zero-setup default; external local servers are optional.")
			.addDropdown((dropdown) => {
				for (const provider of this.plugin.getSemanticProviders()) {
					dropdown.addOption(provider.id, provider.label);
				}
				dropdown.setValue(this.plugin.settings.semanticProviderId).onChange(async (value) => {
					this.plugin.settings.semanticProviderId = value;
					await this.plugin.saveSettings();
					await this.displayLiveSemanticModels(liveModelDropdown, liveModelStatusEl);
					configuredModelText?.setValue(this.getConfiguredProviderModel());
				});
			});

		let localModelText: TextComponent | null = null;
		let liveModelDropdown: DropdownComponent | null = null;
		let configuredModelText: TextComponent | null = null;

		new Setting(containerEl)
			.setName("Local embedding model")
			.setDesc("Transformers.js model downloaded automatically on first build and cached locally by Obsidian/Electron.")
			.addText((text) => {
				localModelText = text;
				return text
					.setPlaceholder(DEFAULT_SETTINGS.semanticTransformersModel)
					.setValue(this.plugin.settings.semanticTransformersModel)
					.onChange(async (value) => {
						const nextModel = value.trim() || DEFAULT_SETTINGS.semanticTransformersModel;
						this.plugin.settings.semanticTransformersModel = nextModel;
						if (this.plugin.settings.semanticProviderId === "transformers") {
							configuredModelText?.setValue(nextModel);
						}
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName("Local compute")
			.setDesc("Auto tries graphics acceleration when Obsidian exposes it, then falls back to the processor.")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("auto", "Auto")
					.addOption("webgpu", "Graphics processor")
					.addOption("cpu", "Processor")
					.setValue(this.plugin.settings.semanticTransformersDevice)
					.onChange(async (value) => {
						this.plugin.settings.semanticTransformersDevice = value as SemanticAutoLinkerSettings["semanticTransformersDevice"];
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
				.setName("Semantic top k")
			.setDesc("Planned number of semantic candidates to retrieve per query span.")
			.addSlider((slider) =>
				slider
					.setLimits(1, 20, 1)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.semanticTopK)
					.onChange(async (value) => {
						this.plugin.settings.semanticTopK = value;
						await this.plugin.saveSettings();
					}),
			);

		const liveModelSetting = new Setting(containerEl)
			.setName("Live provider models")
			.setDesc("Refresh and pick from embedding models currently available for the selected semantic provider.");
		const liveModelStatusEl = liveModelSetting.descEl.createDiv({ cls: "semantic-auto-linker-setting-hint" });

		liveModelSetting
			.addDropdown((dropdown) => {
				liveModelDropdown = dropdown;
				dropdown.addOption("", "Refresh to load models");
				dropdown.setDisabled(true);
				dropdown.onChange(async (value) => {
					if (!value) {
						return;
					}
					this.setConfiguredProviderModel(value);
					configuredModelText?.setValue(value);
					if (this.plugin.settings.semanticProviderId === "transformers") {
						localModelText?.setValue(value);
					}
					await this.plugin.saveSettings();
				});
			})
			.addButton((button) =>
				button.setButtonText("Refresh").onClick(async () => {
					await this.displayLiveSemanticModels(liveModelDropdown, liveModelStatusEl);
				}),
			);

		new Setting(containerEl)
				.setName("Local endpoint")
				.setDesc("Use this local server for semantic embeddings.")
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.semanticOllamaBaseUrl)
					.setValue(this.plugin.settings.semanticOllamaBaseUrl)
					.onChange(async (value) => {
						this.plugin.settings.semanticOllamaBaseUrl = value.trim() || DEFAULT_SETTINGS.semanticOllamaBaseUrl;
						await this.plugin.saveSettings();
						this.scheduleLiveModelRefresh(liveModelDropdown, liveModelStatusEl);
					}),
			);

		new Setting(containerEl)
			.setName("Configured provider model")
			.setDesc("Manual model override used for embedding requests. Pick from the live list above or enter a custom model name.")
			.addText((text) => {
				configuredModelText = text;
				return text
					.setPlaceholder(this.getDefaultProviderModel())
					.setValue(this.getConfiguredProviderModel())
					.onChange(async (value) => {
						const nextModel = value.trim() || this.getDefaultProviderModel();
						this.setConfiguredProviderModel(nextModel);
						if (this.plugin.settings.semanticProviderId === "transformers") {
							localModelText?.setValue(nextModel);
						}
						await this.plugin.saveSettings();
						populateLiveModelDropdown(liveModelDropdown, [], this.getConfiguredProviderModel());
					});
			});

		new Setting(containerEl)
			.setName("Semantic summary length")
			.setDesc("Maximum summary length per note used for semantic indexing.")
			.addSlider((slider) =>
				slider
					.setLimits(120, 800, 20)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.semanticSummaryLength)
					.onChange(async (value) => {
						this.plugin.settings.semanticSummaryLength = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Projection metric")
			.setDesc("Distance basis used for semantic projection views. Cosine normalizes vectors before projection.")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("cosine", "Cosine")
					.addOption("euclidean", "Euclidean")
					.setValue(this.plugin.settings.semanticProjectionMetric)
					.onChange(async (value) => {
						this.plugin.settings.semanticProjectionMetric = value as SemanticAutoLinkerSettings["semanticProjectionMetric"];
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Explorer label distance")
			.setDesc("Show persistent embedding-explorer labels only when the camera is this close or closer.")
			.addSlider((slider) =>
				slider
					.setLimits(200, 1600, 20)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.semanticExplorerLabelDistance)
					.onChange(async (value) => {
						this.plugin.settings.semanticExplorerLabelDistance = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Semantic display threshold")
			.setDesc("Minimum confidence needed to show a semantic suggestion in review.")
			.addSlider((slider) =>
				slider
					.setLimits(0.2, 0.8, 0.01)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.semanticDisplayThreshold)
					.onChange(async (value) => {
						this.plugin.settings.semanticDisplayThreshold = Number(value.toFixed(2));
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Semantic acceptance threshold")
			.setDesc("Similarity threshold used when you explicitly accept semantic suggestions in review. New suggestions start unselected.")
			.addSlider((slider) =>
				slider
					.setLimits(0.4, 0.9, 0.01)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.semanticAcceptanceThreshold)
					.onChange(async (value) => {
						this.plugin.settings.semanticAcceptanceThreshold = Number(value.toFixed(2));
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Auto refresh indexing and embeddings")
			.setDesc("Periodically rebuild note metadata and semantic embeddings when the vault has changed.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoRefreshEnabled).onChange(async (value) => {
					this.plugin.settings.autoRefreshEnabled = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Auto refresh interval")
			.setDesc("How often the plugin checks for changed notes and rebuilds indexes.")
			.addSlider((slider) =>
				slider
					.setLimits(15, 240, 15)
					.setDynamicTooltip()
					.setValue(this.plugin.settings.autoRefreshMinutes)
					.onChange(async (value) => {
						this.plugin.settings.autoRefreshMinutes = value;
						await this.plugin.saveSettings();
					}),
			);

		void this.displayLiveSemanticModels(liveModelDropdown, liveModelStatusEl);
	}

	private scheduleLiveModelRefresh(
		dropdown: DropdownComponent | null,
		statusEl: HTMLDivElement | null,
	): void {
		if (this.modelRefreshTimeoutHandle !== null) {
			window.clearTimeout(this.modelRefreshTimeoutHandle);
		}
		this.modelRefreshTimeoutHandle = window.setTimeout(() => {
			this.modelRefreshTimeoutHandle = null;
			void this.displayLiveSemanticModels(dropdown, statusEl);
		}, 500);
	}

	private scheduleIndexRebuild(): void {
		if (this.indexRebuildTimeoutHandle !== null) {
			window.clearTimeout(this.indexRebuildTimeoutHandle);
		}
		this.indexRebuildTimeoutHandle = window.setTimeout(() => {
			this.indexRebuildTimeoutHandle = null;
			void this.plugin.rebuildIndex();
		}, 500);
	}

	private clearPendingTimers(): void {
		if (this.modelRefreshTimeoutHandle !== null) {
			window.clearTimeout(this.modelRefreshTimeoutHandle);
			this.modelRefreshTimeoutHandle = null;
		}
		if (this.indexRebuildTimeoutHandle !== null) {
			window.clearTimeout(this.indexRebuildTimeoutHandle);
			this.indexRebuildTimeoutHandle = null;
		}
	}

	private async displayLiveSemanticModels(
		dropdown: DropdownComponent | null,
		statusEl: HTMLDivElement | null,
	): Promise<void> {
		if (!dropdown || !statusEl) {
			return;
		}
		const providerId = this.plugin.settings.semanticProviderId;
		const configuredModel = this.getConfiguredProviderModel();
		dropdown.selectEl.empty();
		dropdown.addOption("", "Loading models...");
		dropdown.setValue("");
		dropdown.setDisabled(true);
		statusEl.setText("Loading live semantic models...");

		try {
			const models = await this.plugin.getSemanticProviderModels(providerId);
			populateLiveModelDropdown(dropdown, models, configuredModel);
			if (models.length === 0) {
				statusEl.setText("No live embedding models detected for the selected provider.");
			} else {
				statusEl.setText(`Detected ${models.length} live embedding model${models.length === 1 ? "" : "s"}.`);
			}
		} catch (error) {
			populateLiveModelDropdown(dropdown, [], configuredModel);
			const message = error instanceof Error ? error.message : "Unknown model discovery error";
			statusEl.setText(`Could not load provider models: ${message}`);
		}
	}

	private getConfiguredProviderModel(): string {
		return this.plugin.settings.semanticProviderId === "transformers"
			? this.plugin.settings.semanticTransformersModel
			: this.plugin.settings.semanticOllamaModel;
	}

	private getDefaultProviderModel(): string {
		return this.plugin.settings.semanticProviderId === "transformers"
			? DEFAULT_SETTINGS.semanticTransformersModel
			: DEFAULT_SETTINGS.semanticOllamaModel;
	}

	private setConfiguredProviderModel(value: string): void {
		if (this.plugin.settings.semanticProviderId === "transformers") {
			this.plugin.settings.semanticTransformersModel = value.trim() || DEFAULT_SETTINGS.semanticTransformersModel;
			return;
		}
		this.plugin.settings.semanticOllamaModel = value.trim() || DEFAULT_SETTINGS.semanticOllamaModel;
	}
}

function populateLiveModelDropdown(
	dropdown: DropdownComponent | null,
	models: SemanticProviderModel[],
	configuredModel: string,
): void {
	if (!dropdown) {
		return;
	}
	dropdown.selectEl.empty();
	const seen = new Set<string>();
	if (configuredModel) {
		dropdown.addOption(configuredModel, `Configured: ${configuredModel}`);
		seen.add(configuredModel);
	}
	for (const model of models) {
		if (seen.has(model.id)) {
			continue;
		}
		dropdown.addOption(model.id, model.label);
		seen.add(model.id);
	}
	if (seen.size === 0) {
		dropdown.addOption("", "No models detected");
		dropdown.setValue("");
		dropdown.setDisabled(true);
		return;
	}
	dropdown.setValue(configuredModel || models[0]?.id || "");
	dropdown.setDisabled(false);
}
