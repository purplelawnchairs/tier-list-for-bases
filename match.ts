/** Pure title matching: deciding when a TMDB result is certainly the note's film. */

export interface Film {
	id: number;
	title: string;
	originalTitle: string;
	/** From `release_date`, which TMDB leaves blank for some films. */
	year: number | null;
	overview: string;
	posterPath: string | null;
}

/** The first four-digit year in a value such as `1999`, `1999-03-31` or `March 1999`. */
export function parseYear(text: string): number | null {
	const match = /(?:^|\D)((?:18|19|20|21)\d{2})(?!\d)/.exec(text);
	return match ? Number(match[1]) : null;
}

/**
 * The title to search for. A trailing year goes only when it repeats the note's own year,
 * so `Vantage 2049` from 2017 keeps its number, and never when nothing else would be left.
 */
export function cleanTitle(title: string, year: number | null): string {
	const trimmed = title.trim();
	if (year === null) return trimmed;
	const match = /^(.*?)[\s\-–—_,.]*(?:\((\d{4})\)|\[(\d{4})\]|[\s\-–—_,.](\d{4}))$/.exec(trimmed);
	if (!match) return trimmed;
	const trailing = Number(match[2] ?? match[3] ?? match[4]);
	const rest = match[1].trim();
	return trailing === year && rest !== '' ? rest : trimmed;
}

/** Fold case, accents and punctuation. Symbols stay: `+1` and `1` are different titles. */
export function normaliseTitle(title: string): string {
	const folded = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
	const plain = folded
		// Apostrophes sit inside words, so they vanish; other marks separate words.
		.replace(/['’‘`]/g, '')
		.replace(/\p{P}+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	// A title made only of punctuation would otherwise equal every other such title.
	return plain === '' ? folded.trim() : plain;
}

/**
 * The one film that is safely the note's, or null when a person has to decide. A note with
 * no year is never matched, because a title alone cannot tell a film from its remake.
 */
export function acceptMatch(title: string, year: number | null, films: Film[]): Film | null {
	if (year === null) return null;
	const wanted = normaliseTitle(cleanTitle(title, year));
	const matches = films.filter(
		(film) =>
			film.year !== null &&
			Math.abs(film.year - year) <= 1 &&
			normaliseTitle(film.title) === wanted
	);
	return matches.length === 1 ? matches[0] : null;
}

/**
 * Whether an id the user typed looks like the wrong film. One title containing the other is
 * let through, since notes often drop a subtitle or add one.
 */
export function clearlyDiffers(title: string, year: number | null, film: Film): boolean {
	if (year !== null && film.year !== null && Math.abs(film.year - year) > 1) return true;
	const wanted = ` ${normaliseTitle(cleanTitle(title, year))} `;
	return ![film.title, film.originalTitle].some((candidate) => {
		const other = ` ${normaliseTitle(candidate)} `;
		return other.trim() !== '' && (other.includes(wanted) || wanted.includes(other));
	});
}
