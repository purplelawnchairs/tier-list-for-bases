/**
 * The TMDB client. It takes its request function as an argument, so it needs neither
 * Obsidian nor a network to be tested.
 */
import { isImageData } from './images';
import { Film, parseYear } from './match';

export interface HttpRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	throw: false;
}

export interface HttpResponse {
	status: number;
	headers: Record<string, string>;
	arrayBuffer: ArrayBuffer;
	/** A getter in Obsidian, which throws when the body is not JSON. */
	json: unknown;
}

export type RequestFn = (request: HttpRequest) => Promise<HttpResponse>;

const API_BASE = 'https://api.themoviedb.org/3';
export const POSTER_SIZES = ['w154', 'w185', 'w342'];
export const DEFAULT_POSTER_SIZE = 'w154';

const MAX_CONCURRENT = 3;
const MAX_RETRIES = 3;
const DEFAULT_RETRY_MS = 2000;
/** A server asking for longer than this is better answered by stopping than by hanging. */
const MAX_RETRY_MS = 300000;

/** Reasons to end a whole run, as opposed to failing one film. */
export type StopReason = 'token' | 'offline' | 'busy' | 'cancelled';

export class StopError extends Error {
	constructor(readonly reason: StopReason) {
		super(`Stopped: ${reason}`);
	}
}

export type FilmErrorReason = 'not-found' | 'no-poster' | 'server' | 'bad-image';

export class FilmError extends Error {
	constructor(readonly reason: FilmErrorReason, readonly status = 0) {
		super(`Film failed: ${reason}`);
	}
}

export type StatusAction = 'ok' | 'bad-token' | 'not-found' | 'retry' | 'fail';

export function statusAction(status: number): StatusAction {
	if (status >= 200 && status < 300) return 'ok';
	if (status === 401) return 'bad-token';
	if (status === 404) return 'not-found';
	if (status === 429) return 'retry';
	return 'fail';
}

/** How long a 429 asks us to wait. Retry-After is either seconds or an HTTP date. */
export function retryDelay(header: string | null, nowMs: number): number {
	const text = (header ?? '').trim();
	if (text === '') return DEFAULT_RETRY_MS;
	if (/^\d+$/.test(text)) return Number(text) * 1000;
	const until = Date.parse(text);
	return Number.isNaN(until) ? DEFAULT_RETRY_MS : Math.max(until - nowMs, 0);
}

export type TokenCheck = { kind: 'missing' } | { kind: 'api-key' } | { kind: 'ok'; token: string };

/** TMDB issues two credentials. The 32-character API key cannot be sent as a bearer token. */
export function checkToken(secret: string | null): TokenCheck {
	const token = (secret ?? '').trim().replace(/^Bearer\s+/i, '');
	if (token === '') return { kind: 'missing' };
	if (/^[0-9a-f]{32}$/i.test(token)) return { kind: 'api-key' };
	return { kind: 'ok', token };
}

/** The wanted size if TMDB still offers it, else the next one up. */
export function pickSize(sizes: string[], wanted: string): string {
	if (sizes.indexOf(wanted) !== -1) return wanted;
	const width = (size: string) => (/^w\d+$/.test(size) ? Number(size.slice(1)) : Infinity);
	const larger = sizes
		.filter((size) => width(size) >= width(wanted))
		.sort((a, b) => width(a) - width(b));
	return larger[0] ?? wanted;
}

function headerValue(headers: Record<string, string> | undefined, name: string): string | null {
	// Header case differs between desktop and mobile.
	const key = Object.keys(headers ?? {}).find((k) => k.toLowerCase() === name);
	return key && headers ? headers[key] : null;
}

/** Read an untrusted answer as fields that may hold anything, or be missing. */
function fields(raw: unknown): Record<string, unknown> {
	return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
}

function toFilm(answer: unknown): Film | null {
	const raw = fields(answer);
	if (typeof raw.id !== 'number') return null;
	const text = (value: unknown) => (typeof value === 'string' ? value : '');
	return {
		id: raw.id,
		title: text(raw.title),
		originalTitle: text(raw.original_title),
		year: parseYear(text(raw.release_date)),
		overview: text(raw.overview),
		posterPath: text(raw.poster_path) || null,
	};
}

/** Settles as soon as the signal fires, since `requestUrl` itself cannot be aborted. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(new StopError('cancelled'));
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener('abort', onAbort);
		const settle = () => signal.removeEventListener('abort', onAbort);
		promise.then(
			(value) => {
				settle();
				resolve(value);
			},
			(error: Error) => {
				settle();
				reject(error);
			}
		);
	});
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export class TmdbClient {
	private active = 0;
	private waiting: Array<() => void> = [];
	/** Set by a 429, and honoured by every request rather than only the one refused. */
	private pausedUntil = 0;
	/** Asked for once a session. A promise, so that films fetched together share one answer. */
	private images: Promise<{ base: string; sizes: string[] }> | null = null;

	constructor(
		private request: RequestFn,
		private token: () => string,
		private sleep: (ms: number) => Promise<void> = defaultSleep,
		private now: () => number = Date.now
	) {}

	/** Results for the picker and for matching, most relevant first. */
	async search(title: string, year: number | null, signal: AbortSignal): Promise<Film[]> {
		const first = await this.searchPage(title, null, signal);
		const films = first.films;
		if (year === null || first.pages <= 1) return films;

		// A short title fills many pages, and "exactly one match" cannot be judged from the
		// first of them. Searching each acceptable year narrows it to films that count.
		const known = new Set(films.map((film) => film.id));
		for (const candidate of [year, year - 1, year + 1]) {
			const page = await this.searchPage(title, candidate, signal);
			for (const film of page.films) {
				if (known.has(film.id)) continue;
				known.add(film.id);
				films.push(film);
			}
		}
		return films;
	}

	async film(id: number, signal: AbortSignal): Promise<Film> {
		const film = toFilm(await this.getJson(`/movie/${id}`, signal));
		if (!film) throw new FilmError('server');
		return film;
	}

	async poster(posterPath: string, size: string, signal: AbortSignal): Promise<ArrayBuffer> {
		if (!this.images) {
			this.images = this.imageConfig(signal);
			// A failure is not remembered, or one bad moment would last the session.
			this.images.catch(() => (this.images = null));
		}
		const { base, sizes } = await this.images;
		const url = `${base}${pickSize(sizes, size)}${posterPath}`;
		// The image host is separate and needs no credentials, so it is not sent the token.
		const response = await this.send(url, {}, signal);
		if (!isImageData(response.arrayBuffer)) throw new FilmError('bad-image');
		return response.arrayBuffer;
	}

	private async imageConfig(signal: AbortSignal): Promise<{ base: string; sizes: string[] }> {
		const config = fields(fields(await this.getJson('/configuration', signal)).images);
		const base = config.secure_base_url;
		if (typeof base !== 'string' || !base.startsWith('https://')) throw new FilmError('server');
		const sizes: unknown[] = Array.isArray(config.poster_sizes) ? config.poster_sizes : [];
		return { base, sizes: sizes.filter((size): size is string => typeof size === 'string') };
	}

	private async searchPage(
		title: string,
		year: number | null,
		signal: AbortSignal
	): Promise<{ films: Film[]; pages: number }> {
		const filter = year === null ? '' : `&primary_release_year=${year}`;
		const body = fields(
			await this.getJson(
				`/search/movie?query=${encodeURIComponent(title)}&include_adult=false${filter}`,
				signal
			)
		);
		const results: unknown[] = Array.isArray(body.results) ? body.results : [];
		const films: Film[] = [];
		for (const result of results) {
			const film = toFilm(result);
			if (film) films.push(film);
		}
		return { films, pages: Number(body.total_pages) || 1 };
	}

	private async getJson(path: string, signal: AbortSignal): Promise<unknown> {
		const headers = { Authorization: `Bearer ${this.token()}`, Accept: 'application/json' };
		const response = await this.send(API_BASE + path, headers, signal);
		try {
			return response.json;
		} catch {
			throw new FilmError('server', response.status);
		}
	}

	private async send(
		url: string,
		headers: Record<string, string>,
		signal: AbortSignal
	): Promise<HttpResponse> {
		for (let attempt = 0; ; attempt++) {
			const response = await this.sendOnce(url, headers, signal);
			switch (statusAction(response.status)) {
				case 'ok':
					return response;
				case 'bad-token':
					// Only the API judges the token. The image host refusing a file says nothing of it.
					if (headers.Authorization) throw new StopError('token');
					throw new FilmError('server', response.status);
				case 'not-found':
					throw new FilmError('not-found', response.status);
				case 'fail':
					throw new FilmError('server', response.status);
				case 'retry': {
					const delay = retryDelay(headerValue(response.headers, 'retry-after'), this.now());
					if (attempt >= MAX_RETRIES || delay > MAX_RETRY_MS) throw new StopError('busy');
					this.pausedUntil = Math.max(this.pausedUntil, this.now() + delay);
				}
			}
		}
	}

	private async sendOnce(
		url: string,
		headers: Record<string, string>,
		signal: AbortSignal
	): Promise<HttpResponse> {
		await this.acquire();
		try {
			for (let wait = this.pausedUntil - this.now(); wait > 0; wait = this.pausedUntil - this.now()) {
				await abortable(this.sleep(wait), signal);
			}
			if (signal.aborted) throw new StopError('cancelled');
			try {
				return await abortable(this.request({ url, method: 'GET', headers, throw: false }), signal);
			} catch (e) {
				if (e instanceof StopError) throw e;
				// The original error is dropped on purpose: its text can quote the request,
				// and with it the token.
				throw new StopError('offline');
			}
		} finally {
			this.release();
		}
	}

	private acquire(): Promise<void> {
		if (this.active < MAX_CONCURRENT) {
			this.active++;
			return Promise.resolve();
		}
		return new Promise((resolve) => this.waiting.push(resolve));
	}

	private release(): void {
		// The slot passes straight to the next in line, so the count does not change.
		const next = this.waiting.shift();
		if (next) next();
		else this.active--;
	}
}
