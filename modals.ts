import { App, Modal, Setting, TFile } from 'obsidian';

import { Outcome, RunResult } from './fetcher';
import { parseFilmId } from './images';
import { cleanTitle, Film } from './match';
import { DeletePlan, FAIL_MESSAGES, NoteJob, PosterService, STOP_MESSAGES } from './posters';
import { FilmError, StopError } from './tmdb';

const OVERVIEW_CHARS = 160;

function filmName(film: Film): string {
	return film.year === null ? film.title : `${film.title} (${film.year})`;
}

function openPluginSettings(app: App): void {
	// Not in the public types, though it is the only way to reach a given settings tab.
	const setting = (app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
	setting?.open();
	setting?.openTabById('tier-list-bases');
}

/** Shown when the token is missing, or is the wrong one of the two TMDB issues. */
export class TokenModal extends Modal {
	constructor(app: App, private wrongKind: boolean) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(this.wrongKind ? 'This is not the token TMDB needs' : 'Posters need a TMDB token');
		this.contentEl.createEl('p', {
			text: this.wrongKind
				? 'The saved value looks like the shorter TMDB API key. Posters need the long one, called “API Read Access Token”, from the same page of your TMDB account.'
				: 'Posters come from TMDB, which asks each person to use their own free token. Create one in your TMDB account, then add the “API Read Access Token” in the plugin’s settings.',
		});
		new Setting(this.contentEl).addButton((button) =>
			button
				.setButtonText('Open plugin settings')
				.setCta()
				.onClick(() => {
					this.close();
					openPluginSettings(this.app);
				})
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class ConfirmDeleteModal extends Modal {
	constructor(app: App, private plan: DeletePlan, private onConfirm: (files: TFile[]) => void) {
		super(app);
	}

	onOpen(): void {
		const { recorded, unrecorded } = this.plan;
		let includeUnrecorded = false;
		const chosen = () => (includeUnrecorded ? recorded.concat(unrecorded) : recorded);

		this.setTitle('Delete downloaded posters?');
		this.contentEl.createEl('p', {
			text: `${recorded.length} downloaded ${
				recorded.length === 1 ? 'poster' : 'posters'
			} will move to the trash, and the image property will be cleared on notes that show them.`,
		});

		const footer = new Setting(this.contentEl);
		footer.addButton((button) => button.setButtonText('Keep posters').onClick(() => this.close()));
		footer.addButton((button) => {
			const update = () =>
				button
					.setButtonText(`Delete ${chosen().length} ${chosen().length === 1 ? 'poster' : 'posters'}`)
					.setDisabled(chosen().length === 0);
			button.setWarning().onClick(() => {
				this.close();
				this.onConfirm(chosen());
			});
			update();

			if (unrecorded.length === 0) return;
			// These may be ours with the record lost, or may not be. Only the user can say.
			const extra = new Setting(this.contentEl)
				.setName(`Also delete ${unrecorded.length} without a download record`)
				.setDesc('They are named like downloaded posters, but the plugin has no record of downloading them.')
				.addToggle((toggle) =>
					toggle.setValue(false).onChange((value) => {
						includeUnrecorded = value;
						update();
					})
				);
			this.contentEl.insertBefore(extra.settingEl, footer.settingEl);
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** The one summary at the end of a fetch. */
export class ResultsModal extends Modal {
	constructor(app: App, private result: RunResult, private choose: (path: string, films: Film[]) => void) {
		super(app);
	}

	onOpen(): void {
		const { outcomes, stopped } = this.result;
		const of = (kind: Outcome['kind']) => outcomes.filter((outcome) => outcome.kind === kind);

		this.setTitle('Posters');
		this.modalEl.addClass('tier-list-modal');
		if (stopped) this.contentEl.createEl('p', { text: STOP_MESSAGES[stopped] });

		const counts = this.contentEl.createDiv({ cls: 'tier-list-counts' });
		const count = (label: string, total: number) => {
			const el = counts.createDiv();
			el.createDiv({ cls: 'tier-list-count', text: String(total) });
			el.createDiv({ text: label });
		};
		count('Downloaded', of('downloaded').length);
		count('Already present', of('present').length);
		count('Needs a match', of('needs-match').length);
		count('Failed', of('failed').length);

		this.section('Needs a match', of('needs-match'), (outcome) =>
			outcome.job.year === null
				? 'The note has no year, so no film was matched automatically.'
				: outcome.kind === 'needs-match' && outcome.candidates.length > 0
				? 'No single film has this title and year.'
				: 'TMDB found no film with this title.'
		);
		this.section('Failed', of('failed'), (outcome) => {
			if (outcome.kind !== 'failed') return '';
			const id = outcome.job.filmId;
			const value = id.kind === 'invalid' ? id.text : id.kind === 'valid' ? String(id.id) : '';
			const about = value ? `TMDB id ${value}. ` : outcome.film ? `${filmName(outcome.film)}. ` : '';
			return about + FAIL_MESSAGES[outcome.reason];
		});
		this.section(
			'Check the film',
			outcomes.filter(
				(outcome) => (outcome.kind === 'downloaded' || outcome.kind === 'present') && outcome.differs
			),
			(outcome) =>
				(outcome.kind === 'downloaded' || outcome.kind === 'present') && outcome.film
					? `Its TMDB id belongs to ${filmName(outcome.film)}.`
					: ''
		);
	}

	private section(title: string, outcomes: Outcome[], describe: (outcome: Outcome) => string): void {
		if (outcomes.length === 0) return;
		new Setting(this.contentEl).setName(title).setHeading();
		for (const outcome of outcomes) {
			const row = new Setting(this.contentEl).setName(outcome.job.title).setDesc(describe(outcome));
			row.addButton((button) =>
				button.setButtonText('Choose match').onClick(() => {
					this.choose(outcome.job.path, outcome.kind === 'needs-match' ? outcome.candidates : []);
					button.setButtonText('Choose again');
				})
			);
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Lists films for one note, with a box to search again or look up an id. */
export class PickerModal extends Modal {
	private abort = new AbortController();
	private listEl: HTMLElement;
	private statusEl: HTMLElement;
	/** Discards the answer to a search that a newer one has replaced. */
	private searchCount = 0;

	constructor(
		app: App,
		private posters: PosterService,
		private job: NoteJob,
		private films: Film[],
		private onPick: (film: Film) => void
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(`Choose a film for ${this.job.title}`);
		this.modalEl.addClass('tier-list-modal');

		const form = this.contentEl.createEl('form', { cls: 'tier-list-search' });
		const input = form.createEl('input', {
			type: 'search',
			value: cleanTitle(this.job.title, this.job.year),
			attr: { 'aria-label': 'Film title or TMDB id', placeholder: 'Film title or TMDB id' },
		});
		form.createEl('button', { text: 'Search', cls: 'mod-cta', type: 'submit' });
		form.addEventListener('submit', (ev) => {
			ev.preventDefault();
			void this.search(input.value);
		});

		this.statusEl = this.contentEl.createDiv({ cls: 'tier-list-status', attr: { 'aria-live': 'polite' } });
		this.listEl = this.contentEl.createDiv({ cls: 'tier-list-films' });

		if (this.films.length > 0) this.show(this.films);
		else void this.search(input.value);
	}

	onClose(): void {
		this.abort.abort();
		this.contentEl.empty();
	}

	private async search(text: string): Promise<void> {
		const query = text.trim();
		if (query === '') return;
		const turn = ++this.searchCount;
		this.statusEl.setText('Searching TMDB…');
		this.listEl.empty();

		try {
			// Digits may be an id or a title such as 1917, so both are looked up.
			const id = parseFilmId(query);
			const byId = id.kind === 'valid' ? await this.filmOrNull(id.id) : null;
			const byTitle = await this.posters.search(query, null, this.abort.signal);
			if (turn !== this.searchCount) return;
			this.show(byId ? [byId, ...byTitle.filter((film) => film.id !== byId.id)] : byTitle);
		} catch (e) {
			if (turn !== this.searchCount || this.abort.signal.aborted) return;
			this.statusEl.setText(e instanceof StopError ? STOP_MESSAGES[e.reason] : FAIL_MESSAGES.server);
		}
	}

	private async filmOrNull(id: number): Promise<Film | null> {
		try {
			return await this.posters.film(id, this.abort.signal);
		} catch (e) {
			if (e instanceof FilmError) return null;
			throw e;
		}
	}

	private show(films: Film[]): void {
		this.listEl.empty();
		this.statusEl.setText(films.length === 0 ? 'No films found. Try another title, or a TMDB id.' : '');
		for (const film of films) {
			const el = this.listEl.createEl('button', { cls: 'tier-list-film', type: 'button' });
			const name = el.createDiv({ cls: 'tier-list-film-name' });
			name.createSpan({ text: film.title });
			name.createSpan({
				cls: 'tier-list-film-detail',
				text: `${film.year ?? 'Year unknown'}${film.posterPath ? '' : ', no poster'}`,
			});
			const overview = film.overview.trim();
			el.createDiv({
				cls: 'tier-list-film-overview',
				text:
					overview.length > OVERVIEW_CHARS
						? `${overview.slice(0, OVERVIEW_CHARS).trimEnd()}…`
						: overview || 'No overview.',
			});
			el.addEventListener('click', () => {
				this.close();
				this.onPick(film);
			});
		}
	}
}
