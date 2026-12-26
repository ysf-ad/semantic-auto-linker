import ForceGraph3D, { type ForceGraph3DInstance, type LinkObject, type NodeObject } from "3d-force-graph";
import * as THREE from "three";
import { Modal, Notice, Setting, setIcon, type App } from "obsidian";
import type SemanticAutoLinkerPlugin from "./main";
import type { SemanticProjectionPoint } from "./types";
import type { SemanticIndex } from "./semantic-index";

type ProjectionDimensions = 2 | 3;
type ProjectionScope = "notes" | "concepts";
type ColorMode = "semantic" | "location" | "none";

const DEFAULT_DISPLAY_LIMIT = 1500;
const DISPLAY_LIMIT_STEP = 1500;
const FAST_WEBGL_NODE_THRESHOLD = 2000;
const ACTIVE_NEIGHBORHOOD_SIZE = 400;
const ACTIVE_NEIGHBORHOOD_FILTER = "__active_neighborhood__";
const MAX_VISIBLE_LABELS = 60;

interface ExplorerNode extends NodeObject {
	id: string;
	label: string;
	parentTitle: string;
	kind: "note" | "concept";
	path: string;
	region: string;
	x: number;
	y: number;
	z: number;
	fx: number;
	fy: number;
	fz: number;
	color: string;
	cluster: number;
}

interface ExplorerLink extends LinkObject<ExplorerNode> {
	source: string;
	target: string;
	weight: number;
}

export class EmbeddingExplorerModal extends Modal {
	private plugin: SemanticAutoLinkerPlugin;
	private semanticIndex: SemanticIndex;
	private projectionScope: ProjectionScope = "notes";
	private dimensions: ProjectionDimensions = 3;
	private colorMode: ColorMode = "semantic";
	private selectedRegion = "";
	private displayLimit: number = DEFAULT_DISPLAY_LIMIT;
	private totalFilteredCount = 0;
	private allProjectedPoints: SemanticProjectionPoint[] = [];
	private displayLimitControlEl: HTMLElement | null = null;
	private displayLimitSelectEl: HTMLSelectElement | null = null;
	private loadMoreButtonEl: HTMLButtonElement | null = null;
	private fastWebGlMode = false;
	private graphHostEl: HTMLElement | null = null;
	private labelLayerEl: HTMLElement | null = null;
	private projectionSettingsEl: HTMLDetailsElement | null = null;
	private summaryEl: HTMLElement | null = null;
	private graph: ForceGraph3DInstance<ExplorerNode, ExplorerLink> | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private points: SemanticProjectionPoint[] = [];
	private currentNodes: ExplorerNode[] = [];
	private labelPool: HTMLElement[] = [];
	private lastLabelCameraKey = "";
	private labelFrame = 0;
	private renderFitTimeoutHandle: number | null = null;
	private fitCloserTimeoutHandle: number | null = null;
	private sharedSphereGeometry: THREE.SphereGeometry | null = null;
	private lowPolySphereGeometry: THREE.SphereGeometry | null = null;
	private materialByColor = new Map<string, THREE.MeshBasicMaterial>();
	private loadingOverlayEl: HTMLElement | null = null;
	private projectionRunId = 0;

	constructor(app: App, plugin: SemanticAutoLinkerPlugin, semanticIndex: SemanticIndex) {
		super(app);
		this.plugin = plugin;
		this.semanticIndex = semanticIndex;
	}

	onOpen(): void {
		const { contentEl, titleEl } = this;
		titleEl.setText("Embedding explorer");
		contentEl.empty();
		contentEl.addClass("semantic-auto-linker-modal");
		contentEl.addClass("semantic-auto-linker-embedding-modal");
		this.modalEl.setCssProps({
			width: "min(1380px, 96vw)",
			maxWidth: "96vw",
			height: "min(920px, 92vh)",
		});

		const toolbar = contentEl.createDiv({ cls: "semantic-auto-linker-embedding-toolbar" });
		this.createSelectControl(toolbar, "Scope", this.projectionScope, [
			{ value: "notes", label: "Notes" },
			{ value: "concepts", label: "Concepts" },
		], async (value) => {
			this.projectionScope = value as ProjectionScope;
			await this.refreshProjection(false);
		});
		this.createSelectControl(toolbar, "Dimensions", String(this.dimensions), [
			{ value: "2", label: "2D" },
			{ value: "3", label: "3D" },
		], async (value) => {
			this.dimensions = Number(value) === 3 ? 3 : 2;
			await this.refreshProjection(false);
		});
		this.createSelectControl(toolbar, "Color", this.colorMode, [
			{ value: "semantic", label: "By semantic cluster" },
			{ value: "location", label: "By location" },
			{ value: "none", label: "Neutral" },
		], (value) => {
			this.colorMode = value as ColorMode;
			this.renderGraph();
		});
		const regions = this.semanticIndex.getProjectionRegions();
		const activeFile = this.app.workspace.getActiveFile();
		const filterOptions: Array<{ value: string; label: string }> = [
			{ value: "", label: "All notes" },
		];
		if (activeFile) {
			filterOptions.push({
				value: ACTIVE_NEIGHBORHOOD_FILTER,
				label: `Near ${truncateLabel(activeFile.basename, 18)} (${ACTIVE_NEIGHBORHOOD_SIZE})`,
			});
		}
		for (const region of regions) {
			filterOptions.push({ value: region, label: region });
		}
		if (filterOptions.length > 1) {
			this.createSelectControl(toolbar, "View", this.selectedRegion, filterOptions, (value) => {
				this.selectedRegion = value;
				this.applyFilterAndRender();
			});
		}

		const limitWrapper = toolbar.createDiv({ cls: "semantic-auto-linker-vault-control" });
		limitWrapper.createEl("label", { text: "Display" });
		const limitSelect = limitWrapper.createEl("select");
		for (const option of [
			{ value: "1500", label: "1,500" },
			{ value: "3000", label: "3,000" },
			{ value: "5000", label: "5,000" },
			{ value: "0", label: "All" },
		]) {
			const optionEl = limitSelect.createEl("option", { text: option.label });
			optionEl.value = option.value;
			optionEl.selected = Number(option.value) === this.displayLimit;
		}
		limitSelect.onchange = () => {
			this.displayLimit = Number(limitSelect.value);
			this.applyFilterAndRender();
		};
		this.displayLimitControlEl = limitWrapper;
		this.displayLimitSelectEl = limitSelect;

		const loadMoreButton = toolbar.createEl("button", { text: `+${DISPLAY_LIMIT_STEP.toLocaleString()}` });
		loadMoreButton.onclick = () => {
			if (this.displayLimit <= 0) {
				return;
			}
			const nextLimit = this.displayLimit + DISPLAY_LIMIT_STEP;
			this.displayLimit = nextLimit >= this.totalFilteredCount ? 0 : nextLimit;
			this.syncDisplayLimitControls();
			this.applyFilterAndRender();
		};
		this.loadMoreButtonEl = loadMoreButton;
		this.syncDisplayLimitControls();
		const fitButton = toolbar.createEl("button", { text: "Fit view" });
		fitButton.onclick = () => this.fitCloser(300);
		const refreshButton = toolbar.createEl("button", { text: "Refresh projection" });
		refreshButton.onclick = () => void this.refreshProjection(true);
		const info = toolbar.createSpan({ cls: "semantic-auto-linker-graph-info" });
		setIcon(info, "info");
			info.setAttribute("title", "Projection help");

		this.projectionSettingsEl = contentEl.createEl("details", { cls: "semantic-auto-linker-embedding-settings" });
		this.projectionSettingsEl.createEl("summary", { text: "Settings" });
		const settingsBody = this.projectionSettingsEl.createDiv({ cls: "semantic-auto-linker-embedding-settings-body" });
		const metricSetting = new Setting(settingsBody)
			.setName("Metric")
			.setDesc("Cosine normalizes vectors first. Euclidean keeps the raw vector scale.")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("cosine", "Cosine")
					.addOption("euclidean", "Euclidean")
					.setValue(this.plugin.settings.semanticProjectionMetric)
					.onChange(async (value) => {
						this.plugin.settings.semanticProjectionMetric = value as SemanticAutoLinkerPlugin["settings"]["semanticProjectionMetric"];
						await this.plugin.saveSettings();
						await this.refreshProjection(false);
					}),
			);
		metricSetting.settingEl.addClass("semantic-auto-linker-embedding-setting-row");

		const labelDistanceSetting = new Setting(settingsBody)
			.setName("Label distance")
			.setDesc("Nearest labels within this distance stay visible; farther labels fade out.")
			.addSlider((slider) =>
				slider
					.setLimits(200, 1600, 20)
					.setValue(this.plugin.settings.semanticExplorerLabelDistance)
					.onChange(async (value) => {
						this.plugin.settings.semanticExplorerLabelDistance = value;
						await this.plugin.saveSettings();
						this.lastLabelCameraKey = "";
						this.updateLabelPositions();
					}),
			);
		labelDistanceSetting.settingEl.addClass("semantic-auto-linker-embedding-setting-row");

		this.summaryEl = contentEl.createDiv({ cls: "semantic-auto-linker-embedding-summary" });
		this.graphHostEl = contentEl.createDiv({ cls: "semantic-auto-linker-embedding-host" });
		this.loadingOverlayEl = this.graphHostEl.createDiv({ cls: "semantic-auto-linker-loading-overlay" });
		const controlsHint = this.graphHostEl.createDiv({ cls: "semantic-auto-linker-embedding-controls-hint" });
		controlsHint.setText("Drag: rotate  Shift+drag: pan  Scroll: zoom");
		this.createGraph();
		void this.refreshProjection(false);
	}

	onClose(): void {
		this.projectionRunId += 1;
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		if (this.labelFrame) {
			window.cancelAnimationFrame(this.labelFrame);
			this.labelFrame = 0;
		}
		if (this.renderFitTimeoutHandle !== null) {
			window.clearTimeout(this.renderFitTimeoutHandle);
			this.renderFitTimeoutHandle = null;
		}
		if (this.fitCloserTimeoutHandle !== null) {
			window.clearTimeout(this.fitCloserTimeoutHandle);
			this.fitCloserTimeoutHandle = null;
		}
		this.graph?._destructor();
		this.graph = null;
		this.disposeThreeResources();
		this.labelPool = [];
		this.allProjectedPoints = [];
		this.displayLimitControlEl = null;
		this.displayLimitSelectEl = null;
		this.loadMoreButtonEl = null;
		this.lastLabelCameraKey = "";
		this.labelLayerEl = null;
		this.loadingOverlayEl = null;
		this.projectionSettingsEl = null;
		this.currentNodes = [];
		this.contentEl.empty();
		this.modalEl.setCssProps({
			width: "",
			maxWidth: "",
			height: "",
		});
	}

	private createGraph(): void {
		if (!this.graphHostEl) {
			return;
		}

		this.graph = new ForceGraph3D(this.graphHostEl, {
			controlType: "orbit",
		}) as ForceGraph3DInstance<ExplorerNode, ExplorerLink>;
		this.graph
			.backgroundColor("rgba(0,0,0,0)")
			.showNavInfo(false)
			.nodeId("id")
			.nodeLabel((node: ExplorerNode) => this.projectionScope === "notes" ? node.label : `${node.label} | ${node.parentTitle}`)
			.nodeColor((node: ExplorerNode) => node.color)
			.nodeVal(4)
			.nodeThreeObject((node: ExplorerNode) => this.createNodeObject(node))
			.linkDirectionalParticles((link: ExplorerLink) => this.fastWebGlMode ? 0 : (link.weight >= 0.72 ? 1 : 0))
			.linkDirectionalParticleWidth(0.8)
			.linkDirectionalParticleSpeed(0.0025)
			.linkColor(() => "rgba(141, 152, 164, 0.28)")
			.linkWidth((link: ExplorerLink) => this.fastWebGlMode ? 0 : (0.4 + link.weight * 1.2))
			.linkOpacity(0.4)
			.enableNodeDrag(false)
			.cooldownTicks(0)
			.onNodeClick((node: ExplorerNode) => {
				void this.app.workspace.openLinkText(node.path, "", true);
			});

		this.labelLayerEl = this.graphHostEl.createDiv({ cls: "semantic-auto-linker-embedding-label-layer" });

		this.resizeObserver = new ResizeObserver(() => {
			if (!this.graph || !this.graphHostEl) {
				return;
			}
			this.graph.width(Math.max(480, this.graphHostEl.clientWidth)).height(Math.max(520, this.graphHostEl.clientHeight));
			this.updateLabelPositions();
		});
		this.resizeObserver.observe(this.graphHostEl);
		this.startLabelLoop();
	}

	private async refreshProjection(forceNotice: boolean): Promise<void> {
		const runId = ++this.projectionRunId;
		this.setProjectionLoading(true, "Computing PCA projection...");
		try {
			const points = await this.semanticIndex.buildProjection(this.dimensions, this.projectionScope, {
				maxPoints: this.projectionScope === "concepts" ? DEFAULT_DISPLAY_LIMIT : undefined,
				forceRefresh: forceNotice,
			});
			if (runId !== this.projectionRunId) {
				return;
			}
			this.allProjectedPoints = points;
			this.applyFilterAndRender();
			if (forceNotice) {
				new Notice(`Updated ${this.projectionScope} PCA ${this.dimensions}D embedding view.`);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : "Projection failed";
			if (this.summaryEl) {
				this.summaryEl.empty();
				this.summaryEl.createDiv({ text: `Projection failed: ${message}` });
			}
		} finally {
			if (runId === this.projectionRunId) {
				this.setProjectionLoading(false, "");
			}
		}
	}

	private setProjectionLoading(loading: boolean, message: string): void {
		if (!this.loadingOverlayEl) {
			return;
		}
		this.loadingOverlayEl.toggleClass("is-active", loading);
		this.loadingOverlayEl.empty();
		if (!loading) {
			return;
		}
		this.loadingOverlayEl.createDiv({ cls: "semantic-auto-linker-loading-spinner" });
		this.loadingOverlayEl.createDiv({ text: message, cls: "semantic-auto-linker-loading-message" });
	}

	private applyFilterAndRender(): void {
		let filtered = this.allProjectedPoints;
		if (this.selectedRegion === ACTIVE_NEIGHBORHOOD_FILTER) {
			const activeFile = this.app.workspace.getActiveFile();
			if (activeFile) {
				const allowed = this.semanticIndex.getSemanticNeighborhoodPaths(activeFile.path, ACTIVE_NEIGHBORHOOD_SIZE);
				if (allowed.size > 0) {
					filtered = filtered.filter((point) => allowed.has(point.path));
				}
			}
		} else if (this.selectedRegion) {
			filtered = filtered.filter((point) => point.region === this.selectedRegion);
		}
		this.totalFilteredCount = filtered.length;
		this.points = this.displayLimit > 0 && filtered.length > this.displayLimit
			? sampleEvenlyPoints(filtered, this.displayLimit)
			: filtered;
		this.fastWebGlMode = this.points.length > FAST_WEBGL_NODE_THRESHOLD;
		this.syncDisplayLimitControls();
		this.renderGraph();
	}

	private syncDisplayLimitControls(): void {
		const needsLimit = this.totalFilteredCount > DEFAULT_DISPLAY_LIMIT;
		if (this.displayLimitControlEl) {
			this.displayLimitControlEl.setCssProps({ display: needsLimit ? "" : "none" });
		}
		if (this.displayLimitSelectEl) {
			const targetValue = String(this.displayLimit);
			const hasOption = Array.from(this.displayLimitSelectEl.options).some((opt) => opt.value === targetValue);
			this.displayLimitSelectEl.value = hasOption ? targetValue : "0";
		}
		if (this.loadMoreButtonEl) {
			const canExpand = needsLimit && this.displayLimit > 0 && this.displayLimit < this.totalFilteredCount;
			this.loadMoreButtonEl.setCssProps({ display: canExpand ? "" : "none" });
			if (canExpand) {
				const remaining = this.totalFilteredCount - this.displayLimit;
				const nextStep = Math.min(DISPLAY_LIMIT_STEP, remaining);
				this.loadMoreButtonEl.setText(`+${nextStep.toLocaleString()}`);
			}
		}
	}

	private renderGraph(): void {
		if (!this.graph || !this.graphHostEl || !this.summaryEl) {
			return;
		}

		this.summaryEl.empty();
		if (this.points.length === 0) {
			this.summaryEl.createDiv({ text: "No semantic vectors are available for projection yet." });
			this.graph.graphData({ nodes: [], links: [] });
			return;
		}

		const nodes = buildExplorerNodes(this.points, this.colorMode);
		const neighborCount = this.fastWebGlMode ? 2 : 3;
		const links = buildNeighborLinks(this.points, neighborCount);
		this.currentNodes = nodes;
		this.lastLabelCameraKey = "";

		this.graph
			.width(Math.max(480, this.graphHostEl.clientWidth))
			.height(Math.max(520, this.graphHostEl.clientHeight))
			.numDimensions(this.dimensions)
			.graphData({ nodes, links });

		const sampledCopy = this.totalFilteredCount > this.points.length
			? `Showing ${this.points.length.toLocaleString()} of ${this.totalFilteredCount.toLocaleString()} ${this.projectionScope} in ${this.dimensions}D. Use Display or +${DISPLAY_LIMIT_STEP.toLocaleString()} to expand.`
			: `${this.points.length.toLocaleString()} ${this.projectionScope} projected with PCA in ${this.dimensions}D. Click a node to open the note.`;
		this.summaryEl.createDiv({
			text: sampledCopy,
			cls: "semantic-auto-linker-embedding-summary-main",
		});
		if (this.fastWebGlMode) {
			this.summaryEl.createDiv({ text: "Fast WebGL mode active" });
		}
		this.summaryEl.createDiv({ text: `${links.length} neighborhood links` });
		this.summaryEl.createDiv({
			text:
				this.colorMode === "semantic"
					? "Colored by semantic neighborhood cluster"
					: this.colorMode === "location"
						? "Colored by top-level folder"
						: "Neutral node colors",
		});
		this.summaryEl.createDiv({ text: "Global structure preserved" });
		if (this.dimensions === 3) {
			renderSeparationMatrixAccordion(this.summaryEl, this.points);
		}
		this.renderLabelLayer();
		if (this.renderFitTimeoutHandle !== null) {
			window.clearTimeout(this.renderFitTimeoutHandle);
		}
		this.renderFitTimeoutHandle = window.setTimeout(() => {
			this.renderFitTimeoutHandle = null;
			this.fitCloser(300);
			this.lastLabelCameraKey = "";
			this.updateLabelPositions();
		}, 0);
	}

	private createSelectControl(
		containerEl: HTMLElement,
		label: string,
		currentValue: string,
		options: Array<{ value: string; label: string }>,
		onChange: (value: string) => void | Promise<void>,
	): void {
		const wrapper = containerEl.createDiv({ cls: "semantic-auto-linker-vault-control" });
		wrapper.createEl("label", { text: label });
		const select = wrapper.createEl("select");
		for (const option of options) {
			const optionEl = select.createEl("option", { text: option.label });
			optionEl.value = option.value;
			optionEl.selected = option.value === currentValue;
		}
		select.onchange = () => {
			void onChange(select.value);
		};
	}

	private startLabelLoop(): void {
		if (this.labelFrame) {
			window.cancelAnimationFrame(this.labelFrame);
		}
		const tick = () => {
			this.updateLabelPositions();
			this.labelFrame = window.requestAnimationFrame(tick);
		};
		this.labelFrame = window.requestAnimationFrame(tick);
	}

	private fitCloser(durationMs: number): void {
		if (!this.graph) {
			return;
		}
		this.graph.zoomToFit(durationMs, 0);
		if (this.fitCloserTimeoutHandle !== null) {
			window.clearTimeout(this.fitCloserTimeoutHandle);
		}
		this.fitCloserTimeoutHandle = window.setTimeout(() => {
			this.fitCloserTimeoutHandle = null;
			if (!this.graph) {
				return;
			}
			const cameraPosition = this.graph.cameraPosition();
			this.graph.cameraPosition(
				{
					x: (cameraPosition.x ?? 0) * 0.42,
					y: (cameraPosition.y ?? 0) * 0.42,
					z: Math.max(20, (cameraPosition.z ?? 0) * 0.42),
				},
				undefined,
				Math.max(120, durationMs - 80),
			);
		}, Math.max(40, durationMs * 0.35));
	}

	private renderLabelLayer(): void {
		if (!this.labelLayerEl) {
			return;
		}
		this.labelLayerEl.empty();
		this.labelPool = [];
		const poolSize = Math.min(MAX_VISIBLE_LABELS, this.currentNodes.length);
		for (let index = 0; index < poolSize; index += 1) {
			const labelEl = this.labelLayerEl.createDiv({ cls: "semantic-auto-linker-embedding-label" });
			labelEl.setCssProps({ opacity: "0" });
			this.labelPool.push(labelEl);
		}
		this.lastLabelCameraKey = "";
		this.updateLabelPositions();
	}

	private updateLabelPositions(): void {
		if (!this.graph || !this.graphHostEl || !this.labelLayerEl || this.labelPool.length === 0 || this.currentNodes.length === 0) {
			return;
		}
		const width = this.graphHostEl.clientWidth;
		const height = this.graphHostEl.clientHeight;
		const cameraPosition = this.graph.cameraPosition();
		const camX = cameraPosition.x ?? 0;
		const camY = cameraPosition.y ?? 0;
		const camZ = cameraPosition.z ?? 0;
		const labelDistance = this.plugin.settings.semanticExplorerLabelDistance;
		const cameraKey = `${camX.toFixed(1)},${camY.toFixed(1)},${camZ.toFixed(1)}|${width}x${height}|${labelDistance}|${this.currentNodes.length}`;
		if (cameraKey === this.lastLabelCameraKey) {
			return;
		}
		this.lastLabelCameraKey = cameraKey;

		const maxDistance = labelDistance * 1.15;
		const maxDistanceSq = maxDistance * maxDistance;
		const safeLabelDistance = Math.max(1, labelDistance);

		const nearest: Array<{ node: ExplorerNode; distSq: number }> = [];
		for (let index = 0; index < this.currentNodes.length; index += 1) {
			const node = this.currentNodes[index];
			if (!node) {
				continue;
			}
			const dx = (node.x ?? 0) - camX;
			const dy = (node.y ?? 0) - camY;
			const dz = (node.z ?? 0) - camZ;
			const distSq = dx * dx + dy * dy + dz * dz;
			if (distSq > maxDistanceSq) {
				continue;
			}
			nearest.push({ node, distSq });
		}
		nearest.sort((left, right) => left.distSq - right.distSq);

		let poolIndex = 0;
		for (let index = 0; index < nearest.length && poolIndex < this.labelPool.length; index += 1) {
			const entry = nearest[index];
			if (!entry) {
				continue;
			}
			const { node, distSq } = entry;
			const coords = this.graph.graph2ScreenCoords(node.x ?? 0, (node.y ?? 0) + 6, node.z ?? 0);
			const visible = Number.isFinite(coords.x)
				&& Number.isFinite(coords.y)
				&& coords.x >= 0
				&& coords.x <= width
				&& coords.y >= 0
				&& coords.y <= height;
			if (!visible) {
				continue;
			}
			const labelEl = this.labelPool[poolIndex];
			if (!labelEl) {
				break;
			}
			poolIndex += 1;
			const labelText = this.projectionScope === "notes" ? node.label : `${node.label} | ${node.parentTitle}`;
			if (labelEl.dataset.nodeId !== node.id) {
				labelEl.dataset.nodeId = node.id;
				labelEl.setText(labelText);
			}
			const nodeDistance = Math.sqrt(distSq);
			const normalizedDistance = Math.min(1.2, nodeDistance / safeLabelDistance);
			const opacity = Math.max(0.18, 1.08 - normalizedDistance);
			const scale = Math.max(0.62, 1.04 - (normalizedDistance * 0.34));
			labelEl.setCssProps({ opacity: opacity.toFixed(3) });
			labelEl.style.transform = `translate(${coords.x}px, ${coords.y - 14}px) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
		}

		for (let index = poolIndex; index < this.labelPool.length; index += 1) {
			const labelEl = this.labelPool[index];
			if (labelEl) {
				labelEl.setCssProps({ opacity: "0" });
			}
		}
	}

	private createNodeObject(node: ExplorerNode): THREE.Object3D {
		let geometry: THREE.SphereGeometry;
		if (this.fastWebGlMode) {
			if (!this.lowPolySphereGeometry) {
				this.lowPolySphereGeometry = new THREE.SphereGeometry(3.2, 6, 6);
			}
			geometry = this.lowPolySphereGeometry;
		} else {
			if (!this.sharedSphereGeometry) {
				this.sharedSphereGeometry = new THREE.SphereGeometry(3.2, 16, 16);
			}
			geometry = this.sharedSphereGeometry;
		}
		let material = this.materialByColor.get(node.color);
		if (!material) {
			material = new THREE.MeshBasicMaterial({ color: node.color });
			this.materialByColor.set(node.color, material);
		}
		return new THREE.Mesh(geometry, material);
	}

	private disposeThreeResources(): void {
		this.sharedSphereGeometry?.dispose();
		this.sharedSphereGeometry = null;
		this.lowPolySphereGeometry?.dispose();
		this.lowPolySphereGeometry = null;
		for (const material of this.materialByColor.values()) {
			material.dispose();
		}
		this.materialByColor.clear();
	}
}

function sampleEvenlyPoints(items: SemanticProjectionPoint[], maxCount: number): SemanticProjectionPoint[] {
	if (items.length <= maxCount) {
		return items;
	}
	const sampled: SemanticProjectionPoint[] = [];
	const step = items.length / maxCount;
	for (let index = 0; index < maxCount; index += 1) {
		const item = items[Math.floor(index * step)];
		if (item !== undefined) {
			sampled.push(item);
		}
	}
	return sampled;
}

function buildExplorerNodes(points: SemanticProjectionPoint[], colorMode: ColorMode): ExplorerNode[] {
	const clusters = clusterProjection(points, Math.min(8, Math.max(3, Math.round(Math.sqrt(points.length / 2)))));
	return points.map((point, index) => {
		const x = point.x * 180;
		const y = point.y * 180;
		const z = point.z * 180;
		const cluster = clusters[index] ?? 0;
		return {
			id: point.id,
			label: point.title,
			parentTitle: point.parentTitle,
			kind: point.kind,
			path: point.path,
			region: point.region,
			x,
			y,
			z,
			fx: x,
			fy: y,
			fz: z,
			cluster,
			color:
				colorMode === "semantic"
					? colorForCluster(cluster)
					: colorMode === "location"
						? colorForRegion(point.region)
						: "rgba(244, 247, 250, 0.96)",
		};
	});
}

export function buildNeighborLinks(points: SemanticProjectionPoint[], neighborCount: number): ExplorerLink[] {
	const links = new Map<string, ExplorerLink>();
	const count = points.length;
	if (count < 2 || neighborCount <= 0) {
		return [];
	}

	const k = Math.min(neighborCount, count - 1);
	const bestIndices = new Int32Array(k);
	const bestDistSq = new Float64Array(k);

	for (let index = 0; index < count; index += 1) {
		const point = points[index];
		if (!point) {
			continue;
		}
		bestIndices.fill(-1);
		bestDistSq.fill(Number.POSITIVE_INFINITY);
		let worstSlot = 0;
		let worstDistSq = Number.POSITIVE_INFINITY;

		const px = point.x;
		const py = point.y;
		const pz = point.z;

		for (let candidateIndex = 0; candidateIndex < count; candidateIndex += 1) {
			if (candidateIndex === index) {
				continue;
			}
			const candidate = points[candidateIndex];
			if (!candidate) {
				continue;
			}
			const dx = px - candidate.x;
			const dy = py - candidate.y;
			const dz = pz - candidate.z;
			const distSq = dx * dx + dy * dy + dz * dz;
			if (distSq >= worstDistSq) {
				continue;
			}
			bestIndices[worstSlot] = candidateIndex;
			bestDistSq[worstSlot] = distSq;
			worstSlot = 0;
			worstDistSq = bestDistSq[0] ?? Number.POSITIVE_INFINITY;
			for (let slot = 1; slot < k; slot += 1) {
				const slotDist = bestDistSq[slot] ?? Number.POSITIVE_INFINITY;
				if (slotDist > worstDistSq) {
					worstDistSq = slotDist;
					worstSlot = slot;
				}
			}
		}

		for (let slot = 0; slot < k; slot += 1) {
			const targetIndex = bestIndices[slot] ?? -1;
			if (targetIndex < 0) {
				continue;
			}
			const targetPoint = points[targetIndex];
			if (!targetPoint) {
				continue;
			}
			const source = point.id;
			const target = targetPoint.id;
			const edgeId = source < target ? `${source}::${target}` : `${target}::${source}`;
			if (!links.has(edgeId)) {
				const distance = Math.sqrt(bestDistSq[slot] ?? 0);
				links.set(edgeId, {
					source,
					target,
					weight: 1 / (1 + distance),
				});
			}
		}
	}

	return [...links.values()];
}

function colorForRegion(region: string): string {
	const palette = [
		"#9be9a8",
		"#7ee787",
		"#79c0ff",
		"#a5d6ff",
		"#f2cc60",
		"#ffa657",
		"#d2a8ff",
		"#ffb3c1",
		"#8ddbff",
		"#b6e3a1",
	];
	let hash = 0;
	for (let index = 0; index < region.length; index += 1) {
		hash = (hash * 31 + region.charCodeAt(index)) >>> 0;
	}
	return palette[hash % palette.length] ?? "#9be9a8";
}

function colorForCluster(cluster: number): string {
	const palette = [
		"#7ee787",
		"#79c0ff",
		"#f2cc60",
		"#ffa657",
		"#d2a8ff",
		"#ffb3c1",
		"#8ddbff",
		"#b6e3a1",
	];
	return palette[Math.abs(cluster) % palette.length] ?? "#7ee787";
}

function renderSeparationMatrixAccordion(containerEl: HTMLElement, points: SemanticProjectionPoint[]): void {
	const grouped = new Map<string, SemanticProjectionPoint[]>();
	for (const point of points) {
		if (!grouped.has(point.region)) {
			grouped.set(point.region, []);
		}
		grouped.get(point.region)?.push(point);
	}

	const regions = [...grouped.entries()]
		.filter(([, entries]) => entries.length >= 2)
		.map(([region]) => region)
		.sort((left, right) => left.localeCompare(right))
		.slice(0, 8);
	if (regions.length < 2) {
		return;
	}

	const centroids = new Map<string, { x: number; y: number; z: number }>();
	for (const region of regions) {
		const entries = grouped.get(region) ?? [];
		centroids.set(region, {
			x: entries.reduce((sum, point) => sum + point.x, 0) / entries.length,
			y: entries.reduce((sum, point) => sum + point.y, 0) / entries.length,
			z: entries.reduce((sum, point) => sum + point.z, 0) / entries.length,
		});
	}

	const distances: number[] = [];
	for (let rowIndex = 0; rowIndex < regions.length; rowIndex += 1) {
		for (let columnIndex = rowIndex + 1; columnIndex < regions.length; columnIndex += 1) {
			const left = centroids.get(regions[rowIndex] ?? "");
			const right = centroids.get(regions[columnIndex] ?? "");
			if (!left || !right) {
				continue;
			}
			distances.push(Math.sqrt(
				(left.x - right.x) ** 2 +
				(left.y - right.y) ** 2 +
				(left.z - right.z) ** 2,
			));
		}
	}
	const minDistance = distances.length > 0 ? Math.min(...distances) : 0;
	const maxDistance = distances.length > 0 ? Math.max(...distances) : 1;

	const wrapper = containerEl.createEl("details", { cls: "semantic-auto-linker-embedding-matrix" });
	wrapper.createEl("summary", {
			text: "Cluster matrix",
		cls: "semantic-auto-linker-embedding-matrix-title",
	});
	const matrixBody = wrapper.createDiv({ cls: "semantic-auto-linker-embedding-matrix-body" });
	const table = matrixBody.createEl("table");
	const headRow = table.createTHead().insertRow();
	headRow.createEl("th");
	for (const region of regions) {
		const cell = headRow.createEl("th");
		cell.textContent = truncateLabel(region, 10);
	}

	const body = table.createTBody();
	for (const rowRegion of regions) {
		const row = body.insertRow();
		const labelCell = row.createEl("th");
		labelCell.textContent = truncateLabel(rowRegion, 10);
		for (const columnRegion of regions) {
			const cell = row.insertCell();
			if (rowRegion === columnRegion) {
				cell.textContent = "—";
				cell.className = "is-diagonal";
				continue;
			}
			const left = centroids.get(rowRegion);
			const right = centroids.get(columnRegion);
			const value = !left || !right ? 0 : Math.sqrt(
				(left.x - right.x) ** 2 +
				(left.y - right.y) ** 2 +
				(left.z - right.z) ** 2
			);
			cell.textContent = value.toFixed(2);
			const normalized = maxDistance <= minDistance ? 0.5 : (value - minDistance) / (maxDistance - minDistance);
				cell.setCssProps({
					backgroundColor: separationHeatColor(normalized),
					color: normalized > 0.62 ? "rgba(255, 255, 255, 0.96)" : "var(--text-normal)",
				});
		}
	}
}

function truncateLabel(value: string, maxLength: number): string {
	return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function separationHeatColor(normalized: number): string {
	const clamped = Math.min(1, Math.max(0, normalized));
	const red = Math.round(208 - clamped * 114);
	const green = Math.round(59 + clamped * 102);
	const blue = Math.round(72 + clamped * 44);
	const alpha = 0.18 + clamped * 0.38;
	return `rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(3)})`;
}

function clusterProjection(points: SemanticProjectionPoint[], clusterCount: number): number[] {
	if (points.length === 0) {
		return [];
	}
	if (points.length <= clusterCount) {
		return points.map((_, index) => index);
	}

	const centroids = points.slice(0, clusterCount).map((point) => [point.x, point.y, point.z]);
	const assignments = new Array<number>(points.length).fill(0);

	for (let iteration = 0; iteration < 8; iteration += 1) {
		for (let index = 0; index < points.length; index += 1) {
			const point = points[index];
			let bestCluster = 0;
			let bestDistance = Number.POSITIVE_INFINITY;
			for (let centroidIndex = 0; centroidIndex < centroids.length; centroidIndex += 1) {
				const centroid = centroids[centroidIndex];
				if (!centroid || !point) {
					continue;
				}
				const distance = squaredDistance3(point.x, point.y, point.z, centroid[0] ?? 0, centroid[1] ?? 0, centroid[2] ?? 0);
				if (distance < bestDistance) {
					bestDistance = distance;
					bestCluster = centroidIndex;
				}
			}
			assignments[index] = bestCluster;
		}

		for (let centroidIndex = 0; centroidIndex < centroids.length; centroidIndex += 1) {
			let count = 0;
			let totalX = 0;
			let totalY = 0;
			let totalZ = 0;
			for (let index = 0; index < points.length; index += 1) {
				if (assignments[index] !== centroidIndex) {
					continue;
				}
				const point = points[index];
				if (!point) {
					continue;
				}
				totalX += point.x;
				totalY += point.y;
				totalZ += point.z;
				count += 1;
			}
			if (count > 0) {
				centroids[centroidIndex] = [totalX / count, totalY / count, totalZ / count];
			}
		}
	}

	return assignments;
}

function squaredDistance3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
	const dx = ax - bx;
	const dy = ay - by;
	const dz = az - bz;
	return dx * dx + dy * dy + dz * dz;
}
