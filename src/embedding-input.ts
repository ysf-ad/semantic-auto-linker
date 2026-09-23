export function formatEmbeddingInput(text: string, modelId: string, role: "query" | "document"): string {
	const model = modelId.toLowerCase();
	if (model.includes("embeddinggemma")) {
		if (role === "query") return `task: search result | query: ${text}`;
		const [title = "none", ...body] = text.split("\n");
		return `title: ${title || "none"} | text: ${body.join("\n") || text}`;
	}
	if (role === "query" && model.includes("bge-small-en-v1.5")) {
		return `Represent this sentence for searching relevant passages: ${text}`;
	}
	return text;
}
