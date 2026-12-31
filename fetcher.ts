/**
 * The poster run: what to do for each note, in what order, and what to report. The vault is
 * reached through PosterStore, so the whole run can be tested against a fake one.
 */
import { FilmId } from './images';
import { acceptMatch, clearlyDiffers, cleanTitle, Film } from './match';
import { FilmError, StopError, StopReason, TmdbClient } from './tmdb';

export interface PosterJob {
	path: string;
	title: string;
	year: number | null;
	filmId: FilmId;
}

export interface PosterStore {
	/** An already downloaded poster, and whether it is old enough to need replacing. */
	find(id: number): { path: string; stale: boolean } | null;
	/** Create the poster, or replace it in place, and return its path. */
	save(id: number, data: ArrayBuffer, notePath: string): Promise<string>;
	/** Point the note at the poster. False means the note changed meanwhile and was left alone. */
	link(job: PosterJob, id: number, posterPath: string): Promise<boolean>;
}

export type Outcome =
	| { kind: 'downloaded' | 'present'; job: PosterJob; film: Film | null; differs: boolean }
	| { kind: 'needs-match'; job: PosterJob; candidates: Film[] }
	| { kind: 'failed'; job: PosterJob; reason: FailReason; film: Film | null };

export type FailReason =
	| 'invalid-id'
	| 'not-found'
	| 'no-poster'
	| 'server'
	| 'bad-image'
	| 'changed'
	| 'write';

export interface RunResult {
	outcomes: Outcome[];
	stopped: StopReason | null;
}

const WORKERS = 3;

interface Obtained {
	path: string;
	film: Film | null;
	downloaded: boolean;
}

export class PosterFetcher {
	/** Downloads under way, shared by every note that names the same film. */
	private inFlight = new Map<number, Promise<Obtained>>();
	/** Films seen this session, so a second note naming one can still be checked against it. */
	private films = new Map<number, Film>();

	constructor(private client: TmdbClient, private store: PosterStore, private size: () => string) {}

	async run(
		jobs: PosterJob[],
		signal: AbortSignal,
		onProgress: (done: number, total: number) => void = () => undefined
	): Promise<RunResult> {
		const outcomes: Outcome[] = [];
		let stopped: StopReason | null = null;
		let next = 0;

		const worker = async () => {
			while (next < jobs.length && !stopped) {
				const job = jobs[next++];
				try {
					if (signal.aborted) throw new StopError('cancelled');
					outcomes.push(await this.process(job, signal));
				} catch (e) {
					if (e instanceof StopError) {
						// The first reason wins: requests already out may fail differently.
						stopped = stopped ?? e.reason;
						return;
					}
					outcomes.push({
						kind: 'failed',
						job,
						reason: e instanceof FilmError ? e.reason : 'write',
						film: null,
					});
				}
				onProgress(outcomes.length, jobs.length);
			}
		};

		const workers: Array<Promise<void>> = [];
		for (let i = 0; i < WORKERS; i++) workers.push(worker());
		await Promise.all(workers);

		// Workers finish out of order; the summary reads better in the order of the view.
		const order = new Map(jobs.map((job, i) => [job, i] as [PosterJob, number]));
		outcomes.sort((a, b) => (order.get(a.job) ?? 0) - (order.get(b.job) ?? 0));
		return { outcomes, stopped };
	}

	/** Give one note a film the user picked. Throws StopError when the run cannot go on. */
	async assign(job: PosterJob, id: number, signal: AbortSignal): Promise<Outcome> {
		try {
			return await this.attach(job, id, false, signal);
		} catch (e) {
			if (e instanceof StopError) throw e;
			return {
				kind: 'failed',
				job,
				reason: e instanceof FilmError ? e.reason : 'write',
				film: null,
			};
		}
	}

	private async process(job: PosterJob, signal: AbortSignal): Promise<Outcome> {
		if (job.filmId.kind === 'invalid') {
			return { kind: 'failed', job, reason: 'invalid-id', film: null };
		}
		if (job.filmId.kind === 'valid') return this.attach(job, job.filmId.id, true, signal);

		// Without a year nothing can be accepted, so there is no reason to ask TMDB.
		if (job.year === null) return { kind: 'needs-match', job, candidates: [] };

		const candidates = await this.client.search(cleanTitle(job.title, job.year), job.year, signal);
		const film = acceptMatch(job.title, job.year, candidates);
		if (!film) return { kind: 'needs-match', job, candidates };
		return this.attach(job, film.id, false, signal);
	}

	private async attach(
		job: PosterJob,
		id: number,
		typedByUser: boolean,
		signal: AbortSignal
	): Promise<Outcome> {
		const { path, film, downloaded } = await this.obtain(id, job.path, signal);
		if (signal.aborted) throw new StopError('cancelled');
		if (path === '') return { kind: 'failed', job, reason: 'no-poster', film };
		if (!(await this.store.link(job, id, path))) {
			return { kind: 'failed', job, reason: 'changed', film };
		}
		return {
			kind: downloaded ? 'downloaded' : 'present',
			job,
			film,
			differs: typedByUser && film !== null && clearlyDiffers(job.title, job.year, film),
		};
	}

	/** The poster file for a film, downloading it only when the vault has no current copy. */
	private async obtain(id: number, notePath: string, signal: AbortSignal): Promise<Obtained> {
		const running = this.inFlight.get(id);
		if (running) return { ...(await running), downloaded: false };

		const existing = this.store.find(id);
		if (existing && !existing.stale) {
			return { path: existing.path, film: this.films.get(id) ?? null, downloaded: false };
		}

		const download = this.download(id, notePath, signal);
		this.inFlight.set(id, download);
		try {
			return await download;
		} finally {
			this.inFlight.delete(id);
		}
	}

	private async download(id: number, notePath: string, signal: AbortSignal): Promise<Obtained> {
		const film = await this.client.film(id, signal);
		this.films.set(id, film);
		if (!film.posterPath) return { path: '', film, downloaded: false };
		const data = await this.client.poster(film.posterPath, this.size(), signal);
		if (signal.aborted) throw new StopError('cancelled');
		return { path: await this.store.save(id, data, notePath), film, downloaded: true };
	}
}
