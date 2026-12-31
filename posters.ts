/** The Obsidian half of poster downloading: vault files, frontmatter, the token and the record. */
import { App, normalizePath, Notice, requestUrl, TFile } from 'obsidian';

import { Outcome, PosterFetcher, PosterJob, PosterStore, RunResult } from './fetcher';
import {
	isImageExtension,
	parseImageRef,
	posterAge,
	posterFilename,
	posterIdFromPath,
	ResolvedImage,
} from './images';
import { Film } from './match';
import { propertyKey } from './tiers';
import {
	checkToken,
	DEFAULT_POSTER_SIZE,
	RequestFn,
	StopReason,
	TmdbClient,
	TokenCheck,
} from './tmdb';

export interface PosterRecord {
	id: number;
	/** Epoch milliseconds. */
	downloaded: number;
}

export interface TierListSettings {
	/** The name of the secret holding the token. The token itself is never stored here. */
	tokenSecret: string;
	posterSize: string;
	/** Every poster this plugin downloaded, by vault path. */
	posters: Record<string, PosterRecord>;
	/** Image properties posters were written to, so deleting posters knows what to clear. */
	imageProperties: string[];
}

export const DEFAULT_SETTINGS: TierListSettings = {
	tokenSecret: '',
	posterSize: DEFAULT_POSTER_SIZE,
	posters: {},
	imageProperties: [],
};

/** The properties a view is configured with, and the values they held when it was read. */
export interface NoteJob extends PosterJob {
	imageProperty: string;
	idProperty: string;
	imageBefore: unknown;
	idBefore: unknown;
	/** Set when the user picked this film, so it replaces whatever id is there. */
	picked?: boolean;
}

export const STOP_MESSAGES: Record<StopReason, string> = {
	token: 'TMDB rejected the token. Check it in the Tier List for Bases settings.',
	offline: 'TMDB could not be reached. Check the connection and try again.',
	busy: 'TMDB is receiving too many requests. Try again later.',
	cancelled: 'Poster fetch cancelled.',
};

export interface RunState {
	done: number;
	total: number;
}

export interface DeletePlan {
	/** Posters this plugin has a download record for. */
	recorded: TFile[];
	/** Files with a poster's name but no record, so possibly not this plugin's. */
	unrecorded: TFile[];
}

function sameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export class PosterService implements PosterStore {
	/** Replaceable, so the plugin can be exercised in the app without contacting TMDB. */
	request: RequestFn = (request) => requestUrl(request);

	/** The fetch under way, shared by every view so a second press cannot start another. */
	running: RunState | null = null;

	private client: TmdbClient;
	private fetcher: PosterFetcher;
	private listeners = new Set<() => void>();
	/** Ids TMDB did not recognise this session, by note path. */
	private unknownIds = new Map<string, number>();
	private runAbort: AbortController | null = null;
	private runDone: Promise<unknown> = Promise.resolve();
	/** Aborted on unload, to end a pick made after its view had closed. */
	private lifetime = new AbortController();

	constructor(
		private app: App,
		private settings: () => TierListSettings,
		private saveSettings: () => Promise<void>
	) {
		this.client = new TmdbClient(
			(request) => this.request(request),
			() => {
				const check = this.checkToken();
				return check.kind === 'ok' ? check.token : '';
			}
		);
		this.fetcher = new PosterFetcher(this.client, this, () => this.settings().posterSize);
	}

	unload(): void {
		this.runAbort?.abort();
		this.lifetime.abort();
		this.listeners.clear();
	}

	/** Called when progress, the record or a film's status changes. Returns an unsubscriber. */
	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private changed(): void {
		this.listeners.forEach((listener) => listener());
	}

	checkToken(): TokenCheck {
		const name = this.settings().tokenSecret;
		return checkToken(name ? this.app.secretStorage.getSecret(name) : null);
	}

	// -------------------------------------------------------------------------
	// Looking up images
	// -------------------------------------------------------------------------

	resolve(raw: unknown, notePath: string): ResolvedImage & { file: TFile | null } {
		const ref = parseImageRef(raw);
		if (ref.kind !== 'file') return { ref, poster: null, found: false, file: null };

		const file =
			this.app.metadataCache.getFirstLinkpathDest(ref.linkpath, notePath) ??
			this.app.vault.getFileByPath(normalizePath(ref.linkpath));
		return {
			ref,
			file: file && isImageExtension(file.extension) ? file : null,
			found: file !== null,
			poster: file ? this.recordFor(file) : null,
		};
	}

	/**
	 * What is known of a poster file. The filename stands in for a lost record, dated by the
	 * file itself, so posters keep ageing after data.json is deleted or not synced.
	 */
	private recordFor(file: TFile): PosterRecord | null {
		const record = this.settings().posters[file.path];
		if (record) return record;
		const id = posterIdFromPath(file.path);
		return id === null ? null : { id, downloaded: file.stat.mtime };
	}

	private findFile(id: number): TFile | null {
		const posters = this.settings().posters;
		for (const path of Object.keys(posters)) {
			if (posters[path].id !== id) continue;
			const file = this.app.vault.getFileByPath(path);
			if (file) return file;
		}
		return this.app.metadataCache.getFirstLinkpathDest(posterFilename(id), '');
	}

	// -------------------------------------------------------------------------
	// PosterStore
	// -------------------------------------------------------------------------

	find(id: number): { path: string; stale: boolean } | null {
		const file = this.findFile(id);
		const record = file && this.recordFor(file);
		if (!file || !record) return null;
		return { path: file.path, stale: posterAge(record.downloaded, Date.now()) !== 'fresh' };
	}

	async save(id: number, data: ArrayBuffer, notePath: string): Promise<string> {
		let file = this.findFile(id);
		if (!file) {
			const name = posterFilename(id);
			const available = await this.app.fileManager.getAvailablePathForAttachment(name, notePath);
			const folder = available.slice(0, available.lastIndexOf('/') + 1);
			// A different name back means the wanted one is taken by a file the link index has
			// not caught up with. It is this same poster, so it is replaced and not duplicated.
			file = this.app.vault.getFileByPath(folder + name);
			if (!file) file = await this.app.vault.createBinary(available, data);
			else await this.app.vault.modifyBinary(file, data);
		} else {
			await this.app.vault.modifyBinary(file, data);
		}

		this.settings().posters[file.path] = { id, downloaded: Date.now() };
		await this.saveSettings();
		return file.path;
	}

	async link(job: PosterJob, id: number, posterPath: string): Promise<boolean> {
		return this.writeNote(job as NoteJob, id, this.linkText(posterPath, job.path));
	}

	/** The shortest link that leads to this poster and not to a file of the same name. */
	private linkText(posterPath: string, notePath: string): string {
		const file = this.app.vault.getFileByPath(posterPath);
		if (!file) return `[[${posterPath}]]`;
		const short = this.app.metadataCache.fileToLinktext(file, notePath);
		const lands = this.app.metadataCache.getFirstLinkpathDest(short, notePath) === file;
		return `[[${lands ? short : posterPath}]]`;
	}

	/**
	 * Write the id and image together. The note may have been edited while its poster was
	 * downloading, so the values are compared inside the atomic write, where nothing can
	 * change between the check and the save.
	 */
	private async writeNote(job: NoteJob, id: number, image: string | null): Promise<boolean> {
		const file = this.app.vault.getFileByPath(job.path);
		if (!file) return false;

		// A refresh replaces the file in place, so a note already pointing at it needs no
		// write, and must not have its modified time disturbed.
		const current: Record<string, unknown> =
			this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const currentImage = current[propertyKey(current, job.imageProperty)];
		const pointsAt = this.resolve(currentImage, job.path).file;
		const target = image === null ? null : this.resolve(image, job.path).file;
		if (!job.picked && job.filmId.kind === 'valid' && target && pointsAt === target) return true;

		let written = false;
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const imageKey = propertyKey(frontmatter, job.imageProperty);
			const idKey = propertyKey(frontmatter, job.idProperty);
			if (!sameValue(frontmatter[imageKey], job.imageBefore)) return;
			if (!sameValue(frontmatter[idKey], job.idBefore)) return;
			if (job.picked || job.filmId.kind === 'empty') frontmatter[idKey] = id;
			frontmatter[imageKey] = image;
			written = true;
		});
		if (written) await this.rememberImageProperty(job.imageProperty);
		return written;
	}

	private async rememberImageProperty(name: string): Promise<void> {
		const known = this.settings().imageProperties;
		if (known.indexOf(name) !== -1) return;
		known.push(name);
		await this.saveSettings();
	}

	// -------------------------------------------------------------------------
	// Running
	// -------------------------------------------------------------------------

	/** Fetch posters for these notes. Returns null when a fetch is already running. */
	async run(jobs: NoteJob[], signal: AbortSignal): Promise<RunResult | null> {
		// A view can outlive the plugin that made it, when the plugin is updated or turned off.
		if (this.running || this.lifetime.signal.aborted) return null;
		const abort = new AbortController();
		const onAbort = () => abort.abort();
		signal.addEventListener('abort', onAbort);
		this.runAbort = abort;
		this.running = { done: 0, total: jobs.length };
		this.changed();

		try {
			const run = this.fetcher.run(jobs, abort.signal, (done, total) => {
				this.running = { done, total };
				this.changed();
			});
			this.runDone = run;
			const result = await run;
			for (const outcome of result.outcomes) this.noteOutcome(outcome);
			return result;
		} finally {
			signal.removeEventListener('abort', onAbort);
			this.runAbort = null;
			this.running = null;
			this.changed();
		}
	}

	cancel(): void {
		this.runAbort?.abort();
	}

	search(title: string, year: number | null, signal: AbortSignal): Promise<Film[]> {
		return this.client.search(title, year, signal);
	}

	film(id: number, signal: AbortSignal): Promise<Film> {
		return this.client.film(id, signal);
	}

	/**
	 * Give a note the film the user chose. An image of their own is kept: the choice then
	 * changes the id alone.
	 */
	async assign(job: NoteJob, id: number): Promise<string> {
		const picked: NoteJob = { ...job, picked: true };
		const before = this.resolve(job.imageBefore, job.path);
		const ownImage =
			before.ref.kind === 'remote' ||
			(before.ref.kind === 'file' &&
				!before.poster &&
				posterIdFromPath(before.ref.linkpath) === null);

		if (ownImage) {
			const written = await this.writeIdOnly(picked, id);
			this.unknownIds.delete(job.path);
			this.changed();
			return written ? `Saved the TMDB id. ${job.title} keeps its own image.` : CHANGED_MESSAGE;
		}

		const outcome = await this.fetcher.assign(picked, id, this.lifetime.signal);
		if (outcome.kind === 'failed' && outcome.reason === 'no-poster') {
			// The choice still stands. Clearing the image drops any poster of the old film.
			if (!(await this.writeNote(picked, id, null))) return CHANGED_MESSAGE;
			this.unknownIds.delete(job.path);
			this.changed();
			return `Saved the TMDB id. ${FAIL_MESSAGES['no-poster']}`;
		}
		if (outcome.kind === 'failed') return FAIL_MESSAGES[outcome.reason];
		this.unknownIds.delete(job.path);
		this.changed();
		return `Poster set for ${job.title}.`;
	}

	private async writeIdOnly(job: NoteJob, id: number): Promise<boolean> {
		const file = this.app.vault.getFileByPath(job.path);
		if (!file) return false;
		let written = false;
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const idKey = propertyKey(frontmatter, job.idProperty);
			if (!sameValue(frontmatter[idKey], job.idBefore)) return;
			frontmatter[idKey] = id;
			written = true;
		});
		return written;
	}

	private noteOutcome(outcome: Outcome): void {
		const id = outcome.job.filmId;
		if (outcome.kind === 'failed' && outcome.reason === 'not-found' && id.kind === 'valid') {
			this.unknownIds.set(outcome.job.path, id.id);
		} else {
			this.unknownIds.delete(outcome.job.path);
		}
	}

	isUnknownId(path: string, id: number): boolean {
		return this.unknownIds.get(path) === id;
	}

	// -------------------------------------------------------------------------
	// Keeping and deleting the record
	// -------------------------------------------------------------------------

	async onRename(newPath: string, oldPath: string): Promise<void> {
		const unknown = this.unknownIds.get(oldPath);
		if (unknown !== undefined) {
			this.unknownIds.delete(oldPath);
			this.unknownIds.set(newPath, unknown);
		}
		const posters = this.settings().posters;
		if (!posters[oldPath]) return;
		posters[newPath] = posters[oldPath];
		delete posters[oldPath];
		await this.saveSettings();
	}

	/** Forget a deleted poster, or an unrelated file later saved there would count as one. */
	async onDelete(path: string): Promise<void> {
		if (!this.settings().posters[path]) return;
		delete this.settings().posters[path];
		await this.saveSettings();
	}

	planDelete(): DeletePlan {
		const recorded: TFile[] = [];
		const unrecorded: TFile[] = [];
		for (const file of this.app.vault.getFiles()) {
			if (this.settings().posters[file.path]) recorded.push(file);
			else if (posterIdFromPath(file.path) !== null) unrecorded.push(file);
		}
		return { recorded, unrecorded };
	}

	/** Trash these posters and clear the image property of every note that showed one. */
	async deletePosters(files: TFile[]): Promise<void> {
		// A run in progress would put back what is being removed.
		this.cancel();
		await this.runDone.catch(() => undefined);

		// Links are followed while the files still exist to be found.
		const doomed = new Set(files);
		const names = new Set(['image', ...this.settings().imageProperties]);
		const notes: Array<{ note: TFile; name: string; before: unknown; poster: TFile }> = [];
		for (const note of this.app.vault.getMarkdownFiles()) {
			const frontmatter: Record<string, unknown> | undefined =
				this.app.metadataCache.getFileCache(note)?.frontmatter;
			if (!frontmatter) continue;
			names.forEach((name) => {
				const before = frontmatter[propertyKey(frontmatter, name)];
				const poster = this.resolve(before, note.path).file;
				if (poster && doomed.has(poster)) notes.push({ note, name, before, poster });
			});
		}

		let deleted = 0;
		let failed = 0;
		const gone = new Set<TFile>();
		for (const file of files) {
			const path = file.path;
			try {
				await this.app.fileManager.trashFile(file);
			} catch {
				// Counted below with files the user chose to keep when Obsidian asked.
			}
			if (this.app.vault.getFileByPath(path)) {
				failed++;
				continue;
			}
			deleted++;
			gone.add(file);
			await this.onDelete(path);
		}
		for (const { note, name, before, poster } of notes) {
			if (!gone.has(poster)) continue;
			try {
				await this.app.fileManager.processFrontMatter(note, (frontmatter: Record<string, unknown>) => {
					const key = propertyKey(frontmatter, name);
					if (sameValue(frontmatter[key], before)) frontmatter[key] = null;
				});
			} catch {
				failed++;
			}
		}
		this.changed();
		new Notice(
			`Deleted ${deleted} ${deleted === 1 ? 'poster' : 'posters'}.` +
				(failed ? ` ${failed} files could not be changed.` : '')
		);
	}
}

const CHANGED_MESSAGE = 'The note changed while its poster was downloading, so it was left alone.';

export const FAIL_MESSAGES: Record<string, string> = {
	'invalid-id': 'The TMDB id is not a positive whole number.',
	'not-found': 'TMDB has no film with this id.',
	'no-poster': 'TMDB has no poster for this film.',
	server: 'TMDB returned an error.',
	'bad-image': 'TMDB returned something that is not an image.',
	changed: CHANGED_MESSAGE,
	write: 'The poster or the note could not be saved.',
};
