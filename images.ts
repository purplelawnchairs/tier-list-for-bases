/** Pure image-property parsing, plus the naming and ageing rules for downloaded posters. */
import { valueText } from './tiers';

export type ImageRef =
	| { kind: 'none' }
	/** Anything with a URL scheme. Never loaded: opening a Base must not contact a server. */
	| { kind: 'remote' }
	| { kind: 'file'; linkpath: string };

const IMAGE_EXTENSIONS = ['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'];

export function isImageExtension(extension: string): boolean {
	return IMAGE_EXTENSIONS.indexOf(extension.toLowerCase()) !== -1;
}

/** Accepts `[[file.jpg]]`, `![[file.jpg]]`, `[[file.jpg|alias]]` and a plain vault path. */
export function parseImageRef(raw: unknown): ImageRef {
	let text = valueText(raw);
	if (text === '') return { kind: 'none' };

	const link = /^!?\[\[([\s\S]*?)\]\]$/.exec(text);
	if (link) {
		// Only a link can carry an alias or a heading; in a plain path both are filename text.
		text = link[1].split('|')[0].split('#')[0].trim();
		if (text === '') return { kind: 'none' };
	}

	if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return { kind: 'remote' };
	return { kind: 'file', linkpath: text };
}

export function posterFilename(id: number): string {
	return `tmdb-movie-${id}.jpg`;
}

/** The film id in a downloaded poster's name, or null for any other file. */
export function posterIdFromPath(path: string): number | null {
	const match = /(?:^|\/)tmdb-movie-([1-9]\d*)\.jpg$/.exec(path);
	return match ? Number(match[1]) : null;
}

const DAY_MS = 86400000;
/** TMDB allows caching for 6 months. Refreshing is offered well before that runs out. */
export const REFRESH_AFTER_DAYS = 150;
export const EXPIRE_AFTER_DAYS = 180;

export type PosterAge = 'fresh' | 'due' | 'expired';

export function posterAge(downloadedMs: number, nowMs: number): PosterAge {
	const days = (nowMs - downloadedMs) / DAY_MS;
	if (days >= EXPIRE_AFTER_DAYS) return 'expired';
	return days >= REFRESH_AFTER_DAYS ? 'due' : 'fresh';
}

/** Recognise an image by its leading bytes, since an error page can arrive with status 200. */
export function isImageData(data: ArrayBuffer): boolean {
	const bytes = new Uint8Array(data);
	const startsWith = (signature: number[], offset = 0) =>
		bytes.length >= offset + signature.length &&
		signature.every((byte, i) => bytes[offset + i] === byte);

	const jpeg = startsWith([0xff, 0xd8, 0xff]);
	const png = startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const webp = startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8);
	return jpeg || png || webp;
}

export type FilmId = { kind: 'empty' } | { kind: 'valid'; id: number } | { kind: 'invalid'; text: string };

/** TMDB declares ids as 32-bit integers. */
const MAX_FILM_ID = 2147483647;

export function parseFilmId(raw: unknown): FilmId {
	const text = valueText(raw);
	if (text === '') return { kind: 'empty' };
	const id = /^\d+$/.test(text) ? Number(text) : 0;
	return id > 0 && id <= MAX_FILM_ID ? { kind: 'valid', id } : { kind: 'invalid', text };
}

/** The image a note points to, once its link has been looked up in the vault. */
export interface ResolvedImage {
	ref: ImageRef;
	/** Set when the link leads to a file this plugin downloaded. */
	poster: { id: number; downloaded: number } | null;
	/** Whether the link leads to any file at all. */
	found: boolean;
}

export type PosterNeed =
	/** Has a usable image, or one of the user's own that must be left alone. */
	| 'none'
	| 'missing'
	| 'refresh';

/**
 * Whether a note wants a poster from TMDB. Anything the user supplied counts as theirs,
 * including a remote URL and a broken link, and is never replaced.
 */
export function posterNeed(image: ResolvedImage, id: FilmId, nowMs: number): PosterNeed {
	if (image.ref.kind === 'none') return 'missing';
	if (image.ref.kind === 'remote') return 'none';
	if (!image.found) {
		// A link to a poster of ours that has since been deleted is not the user's image.
		return posterIdFromPath(image.ref.linkpath) === null ? 'none' : 'missing';
	}
	if (!image.poster) return 'none';
	if (id.kind !== 'valid' || id.id !== image.poster.id) return 'missing';
	return posterAge(image.poster.downloaded, nowMs) === 'fresh' ? 'none' : 'refresh';
}
