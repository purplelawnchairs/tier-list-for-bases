/** Pure tier logic: reading the configured labels and placing a note's value among them. */

export const DEFAULT_TIERS = ['S', 'A', 'B', 'C', 'D', 'E', 'F'];

export type Placement =
	| { kind: 'tier'; index: number }
	| { kind: 'unranked' }
	/** A value matching no configured tier, kept verbatim so it can be shown on the card. */
	| { kind: 'other'; value: string };

/**
 * The first value of a property. Lists are followed all the way down because an unquoted
 * `[[file.jpg]]` in YAML is a list inside a list, not a link.
 */
export function firstValue(raw: unknown): unknown {
	let value = raw;
	while (Array.isArray(value)) value = value[0];
	return value;
}

/** A property value as trimmed text. Missing, null and blank all come back as ''. */
export function valueText(raw: unknown): string {
	const value = firstValue(raw);
	if (value === null || value === undefined) return '';
	if (typeof value === 'string') return value.trim();
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	try {
		return JSON.stringify(value) ?? '';
	} catch {
		return '';
	}
}

function matchKey(text: string): string {
	return text.trim().toLowerCase();
}

/**
 * The tier labels to draw, in order. Blank and repeated labels are dropped, and a list with
 * nothing left falls back to the defaults so the view never loses all its rows.
 */
export function parseTiers(raw: unknown): string[] {
	const source = Array.isArray(raw) ? raw : raw === null || raw === undefined ? [] : [raw];
	const seen = new Set<string>();
	const labels: string[] = [];

	for (const item of source) {
		const label = valueText(item);
		const key = matchKey(label);
		if (key === '' || seen.has(key)) continue;
		seen.add(key);
		labels.push(label);
	}

	return labels.length > 0 ? labels : DEFAULT_TIERS.slice();
}

export function placeTier(raw: unknown, tiers: string[]): Placement {
	const text = valueText(raw);
	if (text === '') return { kind: 'unranked' };

	const key = matchKey(text);
	const index = tiers.findIndex((label) => matchKey(label) === key);
	return index === -1 ? { kind: 'other', value: text } : { kind: 'tier', index };
}

/**
 * What to write for a label. Numeric labels are written as numbers, but only when the
 * number reads back as the same text: `1.0` would return as `1` and match no tier.
 */
export function tierValue(label: string): string | number {
	const number = Number(label);
	return Number.isFinite(number) && String(number) === label ? number : label;
}

export function samePlacement(a: Placement, b: Placement): boolean {
	if (a.kind === 'tier' && b.kind === 'tier') return a.index === b.index;
	if (a.kind === 'other' && b.kind === 'other') return a.value === b.value;
	return a.kind === b.kind;
}

/**
 * The key a property is stored under in one note. Obsidian treats property names as
 * case-insensitive, so writing `tier-list` beside an existing `Tier-List` would leave the
 * note with two.
 */
export function propertyKey(frontmatter: Record<string, unknown>, name: string): string {
	if (Object.prototype.hasOwnProperty.call(frontmatter, name)) return name;
	const wanted = name.toLowerCase();
	return Object.keys(frontmatter).find((key) => key.toLowerCase() === wanted) ?? name;
}
