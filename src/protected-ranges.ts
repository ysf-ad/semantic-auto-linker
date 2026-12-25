import type { Range } from "./types";
import { getHtmlTagRanges, getNonContentHtmlRanges } from "./non-content";

const FENCE_LINE_REGEX = /^(\s{0,3})(`{3,}|~{3,})(.*)$/gm;
const INLINE_CODE_REGEX = /(`+)([^`]*?)\1/g;
const WIKILINK_REGEX = /\[\[[^[\]]+]]/g;
const MARKDOWN_LINK_REGEX = /!?\[[^[\]]+]\([^)]+\)/g;

export function getProtectedRanges(source: string, skipHeadings: boolean): Range[] {
	const ranges: Range[] = [];

	const frontmatterRange = getFrontmatterRange(source);
	if (frontmatterRange) {
		ranges.push(frontmatterRange);
	}

	for (const range of getFencedCodeRanges(source)) {
		ranges.push(range);
	}

	pushRegexRanges(source, INLINE_CODE_REGEX, ranges);
	pushRegexRanges(source, WIKILINK_REGEX, ranges);
	pushRegexRanges(source, MARKDOWN_LINK_REGEX, ranges);
	pushRegexRanges(source, /(?:https?:\/\/|www\.)[^\s<>]+/gi, ranges);
	pushRegexRanges(source, /%%[\s\S]*?(?:%%|$)/g, ranges);
	pushRegexRanges(source, /<!--[\s\S]*?(?:-->|$)/g, ranges);
	ranges.push(...getNonContentHtmlRanges(source));
	ranges.push(...getHtmlTagRanges(source));

	if (skipHeadings) {
		ranges.push(...getHeadingRanges(source));
	}

	return mergeRanges(ranges);
}

export function overlapsRange(start: number, end: number, ranges: Range[]): boolean {
	return ranges.some((range) => start < range.end && end > range.start);
}

function getFrontmatterRange(source: string): Range | null {
	if (!source.startsWith("---")) {
		return null;
	}

	const closingMatch = source.slice(3).match(/\r?\n---\r?\n?/);
	if (!closingMatch || closingMatch.index === undefined) {
		return null;
	}

	const end = 3 + closingMatch.index + closingMatch[0].length;
	return { start: 0, end };
}

function getFencedCodeRanges(source: string): Range[] {
	const ranges: Range[] = [];
	let openStart: number | null = null;
	let openChar = "";
	let openLength = 0;

	for (const match of source.matchAll(FENCE_LINE_REGEX)) {
		if (match.index === undefined) {
			continue;
		}
		const fence = match[2] ?? "";
		const trailing = (match[3] ?? "").trim();
		const char = fence[0] ?? "";
		if (openStart === null) {
			// Backtick fences cannot contain backticks in their info string (CommonMark)
			if (char === "`" && trailing.includes("`")) {
				continue;
			}
			openStart = match.index;
			openChar = char;
			openLength = fence.length;
		} else if (char === openChar && fence.length >= openLength && trailing.length === 0) {
			ranges.push({ start: openStart, end: match.index + match[0].length });
			openStart = null;
			openChar = "";
			openLength = 0;
		}
	}

	if (openStart !== null) {
		ranges.push({ start: openStart, end: source.length });
	}

	return ranges;
}

function getHeadingRanges(source: string): Range[] {
	const ranges: Range[] = [];
	const lineRegex = /[^\r\n]*(?:\r?\n|$)/g;
	for (const match of source.matchAll(lineRegex)) {
		const rawLine = match[0];
		if (!rawLine || match.index === undefined) {
			continue;
		}
		const line = rawLine.replace(/\r?\n$/, "");
		if (/^\s{0,3}#{1,6}(?:\s|$)/.test(line)) {
			ranges.push({ start: match.index, end: match.index + line.length });
		}
	}

	return ranges;
}

function pushRegexRanges(source: string, regex: RegExp, ranges: Range[]): void {
	for (const match of source.matchAll(regex)) {
		if (match.index === undefined) {
			continue;
		}
		ranges.push({ start: match.index, end: match.index + match[0].length });
	}
}

function mergeRanges(ranges: Range[]): Range[] {
	const sorted = [...ranges].sort((left, right) => left.start - right.start);
	if (sorted.length === 0) {
		return [];
	}

	const first = sorted[0];
	if (!first) {
		return [];
	}

	const merged: Range[] = [{ ...first }];
	for (let index = 1; index < sorted.length; index += 1) {
		const current = sorted[index];
		const previous = merged[merged.length - 1];
		if (!current || !previous) {
			continue;
		}
		if (current.start <= previous.end) {
			previous.end = Math.max(previous.end, current.end);
			continue;
		}
		merged.push({ ...current });
	}

	return merged;
}
