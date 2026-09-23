import { parseDocument, Parser } from "htmlparser2";
import type { Range } from "./types";

export function getNonContentHtmlRanges(source: string): Range[] {
	if (!/<(?:svg|script|style)\b/i.test(source)) return [];
	const document = parseDocument(source, { withStartIndices: true, withEndIndices: true });
	const ranges: Range[] = [];
	function visit(nodes: typeof document.children): void {
		for (const node of nodes) {
			if ("name" in node && ["svg", "script", "style"].includes(node.name)) {
				if (node.startIndex !== null && node.endIndex !== null) {
					ranges.push({ start: node.startIndex, end: node.endIndex + 1 });
				}
			} else if ("children" in node) visit(node.children);
		}
	}
	visit(document.children);
	return ranges;
}

export function removeNonContentHtml(source: string): string {
	const ranges = getNonContentHtmlRanges(source);
	let cursor = 0;
	const parts: string[] = [];
	for (const range of ranges) {
		parts.push(source.slice(cursor, range.start), " ");
		cursor = range.end;
	}
	parts.push(source.slice(cursor));
	return parts.join("");
}

export function getHtmlTagRanges(source: string): Range[] {
	if (!/<\/?[a-z]/i.test(source)) return [];
	const ranges: Range[] = [];
	const parser = new Parser({
		onopentag: () => ranges.push({ start: parser.startIndex, end: parser.endIndex + 1 }),
		onclosetag: (_name, implied) => {
			if (!implied) ranges.push({ start: parser.startIndex, end: parser.endIndex + 1 });
		},
	});
	parser.end(source);
	return ranges;
}
