import {
	BasesEntry,
	BasesPropertyId,
	BasesView,
	debounce,
	HoverParent,
	HoverPopover,
	Keymap,
	Menu,
	Modal,
	Notice,
	QueryController,
	setIcon,
	TFile,
} from 'obsidian';

import { FilmId, parseFilmId, posterAge, posterNeed, PosterNeed } from './images';
import { edgeScroll, movedBeyond } from './layout';
import { Film, parseYear } from './match';
import { PickerModal, ResultsModal, TokenModal } from './modals';
import { NoteJob, PosterService, STOP_MESSAGES } from './posters';
import { parseTiers, Placement, placeTier, propertyKey, samePlacement, tierValue } from './tiers';
import { StopError } from './tmdb';

export const TIER_LIST_VIEW_TYPE = 'tier-list-bases';

export const KEY_TIER = 'tierProperty';
export const KEY_TIERS = 'tiers';
export const KEY_SHOW_UNRANKED = 'showUnranked';
export const KEY_SHOW_IMAGES = 'showImages';
export const KEY_IMAGE = 'imageProperty';
export const KEY_CARD_SIZE = 'cardSize';
export const KEY_SHOW_TITLES = 'showTitles';
export const KEY_DOWNLOAD = 'downloadPosters';
export const KEY_TMDB_ID = 'tmdbIdProperty';
export const KEY_YEAR = 'yearProperty';

export const DEFAULT_TIER: BasesPropertyId = 'note.tier-list';
export const DEFAULT_IMAGE: BasesPropertyId = 'note.image';
export const DEFAULT_TMDB_ID: BasesPropertyId = 'note.tmdb-id';
export const DEFAULT_YEAR: BasesPropertyId = 'note.year';

/** Card width in pixels. */
export const DEFAULT_CARD_SIZE = 100;
export const MIN_CARD_SIZE = 50;
export const MAX_CARD_SIZE = 240;

/** Obsidian's own colours, given to tiers by position so that any labels work. */
const PALETTE = [
	'var(--color-red)',
	'var(--color-orange)',
	'var(--color-yellow)',
	'var(--color-green)',
	'var(--color-cyan)',
	'var(--color-blue)',
	'var(--color-purple)',
	'var(--color-pink)',
];

const MIDDLE_BUTTON = 1;
const DRAG_THRESHOLD_PX = 6;
/** A finger is blunter than a mouse, and drifts a little even while holding still. */
const TOUCH_THRESHOLD_PX = 10;
const HOLD_MS = 300;
const SCROLL_ZONE_PX = 60;
const SCROLL_STEP_PX = 14;
/** How long a moved card may wait for the metadata cache to agree before it is believed. */
const SETTLE_MS = 2000;
const VAULT_EVENT_DELAY_MS = 150;

let nextRowId = 0;

interface Row {
	placement: Placement;
	label: string;
	/** What dropping here writes, or undefined when the row takes no drops. */
	value: string | number | null | undefined;
	el: HTMLElement;
	labelEl: HTMLElement;
	cardsEl: HTMLElement;
}

interface CardEls {
	el: HTMLElement;
	imageEl: HTMLImageElement;
	titleEl: HTMLElement;
	captionEl: HTMLElement;
	valueEl: HTMLElement;
	flagEl: HTMLElement;
	/** The source that last failed to load, so it is not retried on every render. */
	brokenSrc: string;
}

interface Card {
	path: string;
	title: string;
	placement: Placement;
	/** Only Markdown notes have properties to write to. */
	movable: boolean;
	imageSrc: string;
	need: PosterNeed;
	filmId: FilmId;
	yearText: string;
	/** Something about the poster worth telling the user, shown in the card's menu. */
	problem: string;
	/** Whether the problem is one the user has to fix, and so is marked on the card. */
	flagged: boolean;
}

/** A tier change shown before the vault has caught up with it. */
interface PendingMove {
	placement: Placement;
	written: boolean;
}

/** One finger, pen or mouse button held on a card, from press to release. */
interface Press {
	pointerId: number;
	isMouse: boolean;
	path: string;
	movable: boolean;
	origin: { x: number; y: number };
	at: { x: number; y: number };
	holdTimer: number | null;
	lifted: boolean;
	/** Whether a lifted card has travelled; a hold that never does opens the menu. */
	moved: boolean;
	ghostEl: HTMLElement | null;
	target: Row | null;
	scroller: HTMLElement | null;
	frame: number;
	stopListening: () => void;
}

export class TierListView extends BasesView implements HoverParent {
	type = TIER_LIST_VIEW_TYPE;
	hoverPopover: HoverPopover | null = null;

	private rootEl: HTMLElement;
	private barEl: HTMLElement;
	private fetchEl: HTMLButtonElement;
	private progressEl: HTMLElement;
	private cancelEl: HTMLButtonElement;
	private rowsEl: HTMLElement;

	private tiers: string[] = [];
	private rows: Row[] = [];
	private cards = new Map<string, Card>();
	private elCache = new Map<string, CardEls>();
	private pending = new Map<string, PendingMove>();
	/** Writes to one note are chained, so two quick moves cannot land in the wrong order. */
	private writes = new Map<string, Promise<void>>();

	private press: Press | null = null;
	/** An update arrived while a card was held, and is owed a render. */
	private stale = false;
	/** Set when a gesture was a drag or a hold, to ignore the click that trails it. */
	private suppressClick = false;

	private closed = new AbortController();
	private modals = new Set<Modal>();
	private renderSoon = debounce(() => this.render(), VAULT_EVENT_DELAY_MS, true);

	constructor(controller: QueryController, containerEl: HTMLElement, private posters: PosterService) {
		super(controller);

		this.rootEl = containerEl.createDiv({ cls: 'tier-list-view' });
		this.barEl = this.rootEl.createDiv({ cls: 'tier-list-bar' });
		this.fetchEl = this.barEl.createEl('button', { type: 'button' });
		this.progressEl = this.barEl.createSpan({ attr: { role: 'status' } });
		this.cancelEl = this.barEl.createEl('button', { type: 'button', text: 'Cancel' });
		this.barEl.hide();
		this.rowsEl = this.rootEl.createDiv({ cls: 'tier-list-rows' });

		this.registerInteractions();
	}

	onload(): void {
		this.register(this.posters.onChange(() => this.renderSoon()));
		this.registerEvent(this.app.metadataCache.on('changed', (file) => this.settle(file.path)));
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				this.followRename(oldPath, file.path);
				this.renderSoon();
			})
		);
		// Bases reports changes to notes, but not to the images they point at.
		const onFile = (file: unknown) => {
			if (file instanceof TFile && file.extension !== 'md') this.renderSoon();
		};
		this.registerEvent(this.app.vault.on('create', onFile));
		this.registerEvent(this.app.vault.on('modify', onFile));
		this.registerEvent(this.app.vault.on('delete', onFile));
	}

	onunload(): void {
		this.endPress();
		this.closed.abort();
		this.renderSoon.cancel();
		this.modals.forEach((modal) => modal.close());
		this.rootEl.detach();
	}

	// -------------------------------------------------------------------------
	// Data
	// -------------------------------------------------------------------------

	onDataUpdated(): void {
		this.render();
	}

	private render(): void {
		if (this.closed.signal.aborted || !this.data) return;
		// Moving the held card's element would end the gesture, so the update waits.
		if (this.press) {
			this.stale = true;
			return;
		}
		this.stale = false;

		this.readCards();
		this.syncRows();
		this.syncCards();
		this.syncBar();
	}

	/** The frontmatter name behind a property option. */
	private propertyName(key: string, fallback: BasesPropertyId): string {
		const id = this.config.getAsPropertyId(key);
		// The option only offers note properties, but a .base file can be edited by hand.
		return (id && id.startsWith('note.') ? id : fallback).slice('note.'.length);
	}

	private readToggle(key: string, fallback: boolean): boolean {
		const raw = this.config.get(key);
		return raw === undefined || raw === null ? fallback : Boolean(raw);
	}

	private frontmatter(file: TFile): Record<string, unknown> {
		return this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
	}

	private readProperty(file: TFile, name: string): unknown {
		const frontmatter = this.frontmatter(file);
		return frontmatter[propertyKey(frontmatter, name)];
	}

	private readCards(): void {
		const tierName = this.propertyName(KEY_TIER, DEFAULT_TIER);
		const imageName = this.propertyName(KEY_IMAGE, DEFAULT_IMAGE);
		const idName = this.propertyName(KEY_TMDB_ID, DEFAULT_TMDB_ID);
		const yearProp = this.config.getAsPropertyId(KEY_YEAR) ?? DEFAULT_YEAR;
		const showImages = this.readToggle(KEY_SHOW_IMAGES, true);
		const downloads = this.readToggle(KEY_DOWNLOAD, false);
		const now = Date.now();

		this.tiers = parseTiers(this.config.get(KEY_TIERS));
		this.cards = new Map();

		for (const entry of this.data.data) {
			const file = entry.file;
			if (this.cards.has(file.path)) continue;

			const isNote = file.extension === 'md';
			const image = this.posters.resolve(this.readProperty(file, imageName), file.path);
			const filmId = parseFilmId(this.readProperty(file, idName));
			const need = downloads && isNote ? posterNeed(image, filmId, now) : 'none';

			let problem = '';
			let flagged = false;
			const expired = image.poster !== null && posterAge(image.poster.downloaded, now) === 'expired';
			if (expired) {
				problem = 'Poster hidden: TMDB allows keeping one for 6 months. Fetch posters to refresh it.';
			}
			if (need !== 'none' && filmId.kind === 'invalid') {
				problem = `TMDB id “${filmId.text}” is not a positive whole number.`;
				flagged = true;
			} else if (downloads && filmId.kind === 'valid' && this.posters.isUnknownId(file.path, filmId.id)) {
				problem = `TMDB has no film with the id ${filmId.id}.`;
				flagged = true;
			}

			const usable = showImages && image.file && !expired && need !== 'missing';
			this.cards.set(file.path, {
				path: file.path,
				title: file.basename,
				placement:
					this.pending.get(file.path)?.placement ??
					placeTier(this.readProperty(file, tierName), this.tiers),
				movable: isNote,
				imageSrc: usable && image.file ? this.app.vault.getResourcePath(image.file) : '',
				need,
				filmId,
				yearText: downloads ? this.readYear(entry, yearProp) : '',
				problem,
				flagged,
			});
		}
	}

	/** Any property may hold the year, formulas included, so this one goes through Bases. */
	private readYear(entry: BasesEntry, prop: BasesPropertyId): string {
		try {
			const value = entry.getValue(prop);
			return value && value.isTruthy() ? value.toString() : '';
		} catch {
			return '';
		}
	}

	// -------------------------------------------------------------------------
	// Element reuse
	// -------------------------------------------------------------------------

	/** Rows are rebuilt only when the labels change, so cards keep their elements. */
	private syncRows(): void {
		const wanted: Array<Pick<Row, 'placement' | 'label' | 'value'>> = this.tiers.map((label, index) => ({
			placement: { kind: 'tier', index },
			label,
			value: tierValue(label),
		}));
		wanted.push({ placement: { kind: 'other', value: '' }, label: 'Other', value: undefined });
		wanted.push({ placement: { kind: 'unranked' }, label: 'Unranked', value: null });

		const same =
			this.rows.length === wanted.length &&
			this.rows.every((row, i) => row.label === wanted[i].label && row.placement.kind === wanted[i].placement.kind);
		if (!same) {
			this.rowsEl.empty();
			this.rows = wanted.map((row, i) => {
				const el = this.rowsEl.createDiv({ cls: 'tier-list-row' });
				el.dataset.row = String(i);
				const labelEl = el.createDiv({ cls: 'tier-list-label' });
				labelEl.id = `tier-list-label-${nextRowId++}`;
				labelEl.createSpan({ text: row.label });
				const cardsEl = el.createDiv({
					cls: 'tier-list-cards',
					attr: { role: 'group', 'aria-labelledby': labelEl.id },
				});
				if (row.placement.kind === 'tier') {
					el.addClass('is-tier');
					el.style.setProperty('--tier-list-color', PALETTE[i % PALETTE.length]);
				}
				return { ...row, el, labelEl, cardsEl };
			});
		}

		const size = Number(this.config.get(KEY_CARD_SIZE)) || DEFAULT_CARD_SIZE;
		this.rootEl.style.setProperty(
			'--tier-list-card-width',
			`${Math.min(Math.max(size, MIN_CARD_SIZE), MAX_CARD_SIZE)}px`
		);
		this.rootEl.toggleClass('is-text-only', !this.readToggle(KEY_SHOW_IMAGES, true));
		this.rootEl.toggleClass('has-captions', this.readToggle(KEY_SHOW_TITLES, false));
	}

	private syncCards(): void {
		const focused = this.rootEl.ownerDocument.activeElement;
		const showUnranked = this.readToggle(KEY_SHOW_UNRANKED, true);

		const byRow = new Map<Row, HTMLElement[]>();
		for (const row of this.rows) byRow.set(row, []);
		this.cards.forEach((card) => {
			const row = this.rows.find((candidate) =>
				card.placement.kind === 'tier'
					? samePlacement(candidate.placement, card.placement)
					: candidate.placement.kind === card.placement.kind
			);
			if (row) byRow.get(row)?.push(this.syncCard(card).el);
		});

		byRow.forEach((els, row) => {
			if (row.placement.kind === 'other') row.el.toggle(els.length > 0);
			if (row.placement.kind === 'unranked') row.el.toggle(showUnranked);
			// Only elements out of place are touched: moving one reloads and unfocuses it.
			els.forEach((el, i) => {
				if (row.cardsEl.children[i] !== el) row.cardsEl.insertBefore(el, row.cardsEl.children[i] ?? null);
			});
		});

		const removed: string[] = [];
		this.elCache.forEach((els, path) => {
			if (this.cards.has(path)) return;
			els.el.detach();
			removed.push(path);
		});
		for (const path of removed) this.elCache.delete(path);

		if (focused?.instanceOf(HTMLElement) && focused !== this.rootEl.ownerDocument.activeElement) {
			if (this.rootEl.contains(focused)) focused.focus({ preventScroll: true });
		}
	}

	private syncCard(card: Card): CardEls {
		let els = this.elCache.get(card.path);
		if (!els) {
			els = this.createCard();
			this.elCache.set(card.path, els);
		}
		const { el, imageEl, titleEl, captionEl, valueEl, flagEl } = els;
		el.dataset.path = card.path;

		const other = card.placement.kind === 'other' ? card.placement.value : '';
		el.setAttribute(
			'aria-label',
			card.title + (other ? `, tier “${other}”` : '') + (card.flagged ? `. ${card.problem}` : '')
		);
		if (titleEl.textContent !== card.title) {
			titleEl.setText(card.title);
			captionEl.setText(card.title);
		}
		valueEl.setText(other);
		valueEl.toggle(other !== '');
		flagEl.toggle(card.flagged);

		if (card.imageSrc !== (imageEl.getAttribute('src') ?? '')) {
			if (card.imageSrc) imageEl.setAttribute('src', card.imageSrc);
			else imageEl.removeAttribute('src');
		}
		el.toggleClass('has-image', card.imageSrc !== '' && els.brokenSrc !== card.imageSrc);
		return els;
	}

	private createCard(): CardEls {
		// Interaction is delegated to the rows, so a card carries no listeners but the one
		// that `error` needs, since that event does not bubble.
		const el = createDiv({ cls: 'tier-list-card', attr: { tabindex: '0', role: 'button' } });
		const frameEl = el.createDiv({ cls: 'tier-list-frame' });
		const imageEl = frameEl.createEl('img', {
			attr: { alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' },
		});
		const titleEl = frameEl.createDiv({ cls: 'tier-list-title' });
		const flagEl = frameEl.createDiv({ cls: 'tier-list-flag' });
		setIcon(flagEl, 'lucide-alert-triangle');
		const valueEl = el.createDiv({ cls: 'tier-list-value' });
		const captionEl = el.createDiv({ cls: 'tier-list-caption' });

		const els: CardEls = { el, imageEl, titleEl, captionEl, valueEl, flagEl, brokenSrc: '' };
		imageEl.addEventListener('error', () => {
			els.brokenSrc = imageEl.getAttribute('src') ?? '';
			el.removeClass('has-image');
		});
		return els;
	}

	private cardAt(target: EventTarget | null): Card | null {
		// Not `instanceof`, which is false for elements of a pop-out window.
		if (!target || !(target as Node).instanceOf(Element)) return null;
		const path = (target as Element).closest<HTMLElement>('.tier-list-card')?.dataset.path;
		return path ? this.cards.get(path) ?? null : null;
	}

	/** Another plugin may move a note as its tier changes, so state follows it by path. */
	private followRename(oldPath: string, newPath: string): void {
		const rekey = <T>(map: Map<string, T>) => {
			const value = map.get(oldPath);
			if (value === undefined) return;
			map.delete(oldPath);
			map.set(newPath, value);
		};
		rekey(this.elCache);
		rekey(this.pending);
		rekey(this.writes);
		const card = this.cards.get(oldPath);
		if (card) card.path = newPath;
		rekey(this.cards);
		const els = this.elCache.get(newPath);
		if (els) els.el.dataset.path = newPath;
		if (this.press?.path === oldPath) this.press.path = newPath;
	}

	// -------------------------------------------------------------------------
	// Changing a tier
	// -------------------------------------------------------------------------

	private async moveTo(path: string, row: Row): Promise<void> {
		const card = this.cards.get(path);
		const file = this.app.vault.getFileByPath(path);
		const value = row.value;
		if (!card || !file || value === undefined || !card.movable) return;
		if (samePlacement(card.placement, row.placement)) return;

		const move: PendingMove = { placement: row.placement, written: false };
		this.pending.set(path, move);
		this.render();

		const name = this.propertyName(KEY_TIER, DEFAULT_TIER);
		const previous = this.writes.get(path) ?? Promise.resolve();
		const write = previous.then(() =>
			this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				frontmatter[propertyKey(frontmatter, name)] = value;
			})
		);
		// The chain outlives a failure, which is reported below and must not block the next.
		const link = write.then(
			() => undefined,
			() => undefined
		);
		this.writes.set(path, link);

		try {
			await write;
			move.written = true;
			this.settle(file.path);
			window.setTimeout(() => this.release(file.path, move), SETTLE_MS);
		} catch {
			this.release(file.path, move);
			new Notice(`Could not change the tier of ${file.basename}.`);
		} finally {
			// `file.path` follows a rename that happened during the write; `path` does not.
			if (this.writes.get(file.path) === link) this.writes.delete(file.path);
		}
	}

	/** Drop a pending move once the vault agrees with it. */
	private settle(path: string): void {
		const move = this.pending.get(path);
		const file = this.app.vault.getFileByPath(path);
		if (!move?.written || !file) return;
		const name = this.propertyName(KEY_TIER, DEFAULT_TIER);
		if (samePlacement(placeTier(this.readProperty(file, name), this.tiers), move.placement)) {
			this.release(path, move);
		}
	}

	/** Go back to showing what the note says, unless a newer move has taken over. */
	private release(path: string, move: PendingMove): void {
		if (this.pending.get(path) !== move) return;
		this.pending.delete(path);
		this.render();
	}

	// -------------------------------------------------------------------------
	// Pointer, keyboard, hover, open
	// -------------------------------------------------------------------------

	private registerInteractions(): void {
		this.registerDomEvent(this.fetchEl, 'click', () => void this.fetchPosters());
		this.registerDomEvent(this.cancelEl, 'click', () => this.posters.cancel());

		const rows = this.rowsEl;
		this.registerDomEvent(rows, 'pointerdown', (ev: PointerEvent) => this.onPointerDown(ev));
		// Registered for good and not on lift: a browser decides whether a touch can still be
		// stopped from scrolling when it begins, from the listeners present at that moment.
		// Stopping propagation keeps Obsidian's sidebar swipe, which listens further up, still.
		this.registerDomEvent(
			rows,
			'touchmove',
			(ev: TouchEvent) => {
				if (!this.press?.lifted) return;
				if (ev.cancelable) ev.preventDefault();
				ev.stopPropagation();
			},
			{ passive: false }
		);
		this.registerDomEvent(rows, 'dragstart', (ev: DragEvent) => ev.preventDefault());
		this.registerDomEvent(rows, 'selectstart', (ev: Event) => {
			if (this.press) ev.preventDefault();
		});

		this.registerDomEvent(rows, 'click', (ev: MouseEvent) => {
			if (this.suppressClick) return;
			const card = this.cardAt(ev.target);
			if (card) this.open(card, ev);
		});
		// `click` only fires for the primary button, so middle-click arrives as `auxclick`.
		this.registerDomEvent(rows, 'auxclick', (ev: MouseEvent) => {
			const card = ev.button === MIDDLE_BUTTON ? this.cardAt(ev.target) : null;
			if (!card) return;
			ev.preventDefault();
			this.open(card, ev);
		});
		this.registerDomEvent(rows, 'mousedown', (ev: MouseEvent) => {
			// Chromium starts autoscroll on middle mousedown, and only this event stops it.
			if (ev.button === MIDDLE_BUTTON) ev.preventDefault();
		});
		this.registerDomEvent(rows, 'contextmenu', (ev: MouseEvent) => {
			const card = this.cardAt(ev.target);
			if (!card) return;
			ev.preventDefault();
			ev.stopPropagation();
			// A long press also arrives here, during the hold or after it. Touch has its own
			// way to open the menu, on release.
			const pointerType = (ev as PointerEvent).pointerType;
			if (this.press || pointerType === 'touch') return;
			this.showMenu(card, (menu) => menu.showAtMouseEvent(ev));
		});
		this.registerDomEvent(rows, 'keydown', (ev: KeyboardEvent) => {
			const card = this.cardAt(ev.target);
			if (!card || ev.target !== this.elCache.get(card.path)?.el) return;
			if (ev.key === 'Enter') {
				ev.preventDefault();
				this.open(card, ev);
			} else if (ev.key === ' ') {
				ev.preventDefault();
				const rect = (ev.target as HTMLElement).getBoundingClientRect();
				this.showMenu(card, (menu) =>
					menu.showAtPosition({ x: rect.left, y: rect.bottom }, this.rootEl.ownerDocument)
				);
			}
		});
		this.registerDomEvent(rows, 'mouseover', (ev: MouseEvent) => {
			const card = this.press ? null : this.cardAt(ev.target);
			const targetEl = card && this.elCache.get(card.path)?.el;
			// Moving between a card's own children is not a new hover.
			if (!card || !targetEl || targetEl.contains(ev.relatedTarget as Node | null)) return;
			this.app.workspace.trigger('hover-link', {
				event: ev,
				source: 'bases',
				hoverParent: this,
				targetEl,
				linktext: card.path,
				sourcePath: card.path,
			});
		});
	}

	private open(card: Card, ev: MouseEvent | KeyboardEvent): void {
		void this.app.workspace.openLinkText(card.path, '', Keymap.isModEvent(ev));
	}

	private onPointerDown(ev: PointerEvent): void {
		this.suppressClick = false;
		if (this.press) {
			// A second finger makes the gesture ambiguous, so nothing is written.
			if (ev.pointerId !== this.press.pointerId) this.suppressClick = true;
			this.endPress();
			return;
		}
		const card = this.cardAt(ev.target);
		if (ev.button !== 0 || !card) return;

		const isMouse = ev.pointerType === 'mouse';
		const doc = this.rootEl.ownerDocument;
		const onMove = (move: PointerEvent) => this.onPointerMove(move);
		const onUp = (up: PointerEvent) => this.onPointerUp(up);
		const onCancel = (cancel: PointerEvent) => {
			if (cancel.pointerId === this.press?.pointerId) this.endPress();
		};
		const onKey = (key: KeyboardEvent) => {
			if (key.key !== 'Escape' || !this.press?.lifted) return;
			key.preventDefault();
			key.stopPropagation();
			this.suppressClick = true;
			this.endPress();
		};
		// On the document, because a press can be released anywhere, and one that was never
		// seen to end would hold back every later render.
		doc.addEventListener('pointermove', onMove);
		doc.addEventListener('pointerup', onUp);
		doc.addEventListener('pointercancel', onCancel);
		doc.addEventListener('keydown', onKey, true);

		const at = { x: ev.clientX, y: ev.clientY };
		this.press = {
			pointerId: ev.pointerId,
			isMouse,
			path: card.path,
			movable: card.movable,
			origin: at,
			at,
			holdTimer: isMouse ? null : window.setTimeout(() => this.lift(), HOLD_MS),
			lifted: false,
			moved: false,
			ghostEl: null,
			target: null,
			scroller: null,
			frame: 0,
			stopListening: () => {
				doc.removeEventListener('pointermove', onMove);
				doc.removeEventListener('pointerup', onUp);
				doc.removeEventListener('pointercancel', onCancel);
				doc.removeEventListener('keydown', onKey, true);
			},
		};
	}

	private onPointerMove(ev: PointerEvent): void {
		const press = this.press;
		if (!press || ev.pointerId !== press.pointerId) return;
		if (press.isMouse && ev.buttons === 0) {
			// The release happened where this window could not see it.
			this.endPress();
			return;
		}
		press.at = { x: ev.clientX, y: ev.clientY };
		const threshold = press.isMouse ? DRAG_THRESHOLD_PX : TOUCH_THRESHOLD_PX;

		if (!press.moved && movedBeyond(press.origin, press.at, threshold)) {
			if (!press.isMouse && !press.lifted) {
				// Moving before the hold completes is a scroll, which the browser is handling.
				this.endPress();
				return;
			}
			if (!press.movable) return;
			press.moved = true;
			if (!press.lifted) this.lift();
		}
		this.placeGhost();
	}

	private lift(): void {
		const press = this.press;
		const els = press && this.elCache.get(press.path);
		if (!press || !els) return;
		press.lifted = true;
		press.holdTimer = null;

		// Capture waits until a drag is real: taking it on press would retarget the click
		// that opens a note. A finger is captured by the browser from the start.
		if (press.isMouse) this.rowsEl.setPointerCapture(press.pointerId);

		const rect = els.el.getBoundingClientRect();
		const ghost = els.el.cloneNode(true) as HTMLElement;
		ghost.addClass('tier-list-ghost');
		ghost.removeAttribute('tabindex');
		ghost.removeAttribute('aria-label');
		ghost.setAttribute('aria-hidden', 'true');
		ghost.style.left = `${rect.left}px`;
		ghost.style.top = `${rect.top}px`;
		ghost.style.width = `${rect.width}px`;
		// On the body, since a scrolled or transformed ancestor would clip or shift it.
		this.rootEl.ownerDocument.body.appendChild(ghost);
		press.ghostEl = ghost;

		els.el.addClass('is-lifted');
		this.rootEl.addClass('is-dragging');
		press.scroller = this.findScroller();
		this.placeGhost();

		const tick = () => {
			if (this.press !== press) return;
			this.updateDrag(press);
			press.frame = window.requestAnimationFrame(tick);
		};
		press.frame = window.requestAnimationFrame(tick);
	}

	private placeGhost(): void {
		const press = this.press;
		if (!press?.ghostEl) return;
		const dx = press.at.x - press.origin.x;
		const dy = press.at.y - press.origin.y;
		press.ghostEl.style.setProperty('--tier-list-drag', `translate(${dx}px, ${dy}px)`);
	}

	/** Runs every frame, because rows slide under a still pointer while scrolling. */
	private updateDrag(press: Press): void {
		if (!press.moved) return;
		if (press.scroller) {
			const rect = press.scroller.getBoundingClientRect();
			const bottom = Math.min(rect.bottom, this.rootEl.ownerDocument.documentElement.clientHeight);
			press.scroller.scrollTop += Math.round(
				edgeScroll(press.at.y, Math.max(rect.top, 0), bottom, SCROLL_ZONE_PX, SCROLL_STEP_PX)
			);
		}
		this.setTarget(press, this.rowAt(press.at.x, press.at.y));
	}

	private setTarget(press: Press, row: Row | null): void {
		if (press.target === row) return;
		press.target?.el.removeClass('is-target');
		row?.el.addClass('is-target');
		press.target = row;
	}

	/** The row under a point, if it takes drops. The ghost ignores pointers, so it is seen past. */
	private rowAt(x: number, y: number): Row | null {
		const el = this.rootEl.ownerDocument.elementFromPoint(x, y);
		const rowEl = el?.closest<HTMLElement>('.tier-list-row');
		if (!rowEl || !this.rowsEl.contains(rowEl)) return null;
		const row = this.rows[Number(rowEl.dataset.row)];
		return row && row.value !== undefined ? row : null;
	}

	/** An embedded Base does not scroll itself: the note around it does. */
	private findScroller(): HTMLElement | null {
		for (let el: HTMLElement | null = this.rootEl; el; el = el.parentElement) {
			if (el.scrollHeight <= el.clientHeight) continue;
			const overflow = window.getComputedStyle(el).overflowY;
			if (overflow === 'auto' || overflow === 'scroll') return el;
		}
		return null;
	}

	private onPointerUp(ev: PointerEvent): void {
		const press = this.press;
		if (!press || ev.pointerId !== press.pointerId) return;
		if (!press.lifted) {
			this.endPress();
			return;
		}

		this.suppressClick = true;
		// Judged here and not from the last frame, which may predate the final movement.
		const row = press.moved ? this.rowAt(ev.clientX, ev.clientY) : null;
		const { path, moved } = press;
		this.endPress();

		if (row) void this.moveTo(path, row);
		else if (!moved) {
			const card = this.cards.get(path);
			const doc = this.rootEl.ownerDocument;
			if (card) this.showMenu(card, (menu) => menu.showAtPosition({ x: ev.clientX, y: ev.clientY }, doc));
		}
	}

	/** End the gesture without writing, and catch up on anything that arrived during it. */
	private endPress(): void {
		const press = this.press;
		if (!press) return;
		this.press = null;

		if (press.holdTimer !== null) window.clearTimeout(press.holdTimer);
		window.cancelAnimationFrame(press.frame);
		press.stopListening();
		press.ghostEl?.detach();
		press.target?.el.removeClass('is-target');
		this.elCache.get(press.path)?.el.removeClass('is-lifted');
		this.rootEl.removeClass('is-dragging');
		if (this.rowsEl.hasPointerCapture(press.pointerId)) {
			this.rowsEl.releasePointerCapture(press.pointerId);
		}
		if (this.stale) this.render();
	}

	private showMenu(card: Card, show: (menu: Menu) => void): void {
		const menu = new Menu();
		if (card.problem) {
			menu.addItem((item) => item.setTitle(card.problem).setIcon('lucide-info').setIsLabel(true));
			menu.addSeparator();
		}
		if (card.movable) {
			menu.addItem((item) => item.setTitle('Move to tier').setIsLabel(true));
			for (const row of this.rows) {
				if (row.value === undefined) continue;
				if (row.placement.kind === 'unranked' && !this.readToggle(KEY_SHOW_UNRANKED, true)) continue;
				menu.addItem((item) =>
					item
						.setTitle(row.label)
						.setChecked(samePlacement(row.placement, card.placement))
						.onClick(() => {
							void this.moveTo(card.path, row);
							// Closing the menu drops focus, which would send a keyboard user back
							// to the top of the page.
							this.elCache.get(card.path)?.el.focus({ preventScroll: true });
						})
				);
			}
			menu.addSeparator();
		}
		menu.addItem((item) =>
			item
				.setTitle('Open in new tab')
				.setIcon('lucide-file-plus')
				.onClick(() => void this.app.workspace.openLinkText(card.path, '', 'tab'))
		);
		if (card.movable && this.readToggle(KEY_DOWNLOAD, false)) {
			menu.addItem((item) =>
				item
					.setTitle('Choose TMDB match')
					.setIcon('lucide-film')
					.onClick(() => this.choosePoster(card.path, []))
			);
		}
		show(menu);
	}

	// -------------------------------------------------------------------------
	// Posters
	// -------------------------------------------------------------------------

	private syncBar(): void {
		const show = this.readToggle(KEY_DOWNLOAD, false);
		this.barEl.toggle(show);
		if (!show) return;

		const running = this.posters.running;
		const wanted = this.jobs().length;
		this.fetchEl.setText(`Fetch posters (${wanted})`);
		this.fetchEl.disabled = running !== null || wanted === 0;
		this.progressEl.setText(running ? `${running.done} of ${running.total} notes checked` : '');
		this.cancelEl.toggle(running !== null);
	}

	private jobs(): NoteJob[] {
		const jobs: NoteJob[] = [];
		this.cards.forEach((card) => {
			if (card.need === 'none') return;
			const job = this.jobFor(card.path);
			if (job) jobs.push(job);
		});
		return jobs;
	}

	/** Read afresh each time, so a job always compares against the note as it is now. */
	private jobFor(path: string): NoteJob | null {
		const card = this.cards.get(path);
		const file = this.app.vault.getFileByPath(path);
		if (!card || !file) return null;
		const imageProperty = this.propertyName(KEY_IMAGE, DEFAULT_IMAGE);
		const idProperty = this.propertyName(KEY_TMDB_ID, DEFAULT_TMDB_ID);
		const idBefore = this.readProperty(file, idProperty);
		return {
			path,
			title: card.title,
			year: parseYear(card.yearText),
			filmId: parseFilmId(idBefore),
			imageProperty,
			idProperty,
			imageBefore: this.readProperty(file, imageProperty),
			idBefore,
		};
	}

	/** True when a token is ready. Otherwise explains what is missing. */
	private requireToken(): boolean {
		const check = this.posters.checkToken();
		if (check.kind === 'ok') return true;
		this.openModal(new TokenModal(this.app, check.kind === 'api-key'));
		return false;
	}

	private async fetchPosters(): Promise<void> {
		if (this.posters.running || !this.requireToken()) return;
		const result = await this.posters.run(this.jobs(), this.closed.signal);
		if (!result || this.closed.signal.aborted) return;

		if (result.stopped) {
			const saved = result.outcomes.filter((outcome) => outcome.kind === 'downloaded').length;
			new Notice(
				STOP_MESSAGES[result.stopped] + (saved > 0 ? ` ${saved} downloaded before it stopped.` : '')
			);
			return;
		}
		this.openModal(new ResultsModal(this.app, result, (path, films) => this.choosePoster(path, films)));
	}

	private choosePoster(path: string, films: Film[]): void {
		if (!this.requireToken()) return;
		const job = this.jobFor(path);
		if (!job) {
			new Notice('That note is no longer in this view.');
			return;
		}
		this.openModal(
			new PickerModal(this.app, this.posters, job, films, (film) => void this.usePoster(path, film))
		);
	}

	private async usePoster(path: string, film: Film): Promise<void> {
		const job = this.jobFor(path);
		if (!job) return;
		try {
			new Notice(await this.posters.assign(job, film.id));
		} catch (e) {
			new Notice(e instanceof StopError ? STOP_MESSAGES[e.reason] : 'The note could not be changed.');
		}
	}

	private openModal(modal: Modal): void {
		this.modals.add(modal);
		const onClose = modal.onClose.bind(modal) as () => void;
		modal.onClose = () => {
			this.modals.delete(modal);
			onClose();
		};
		modal.open();
	}
}
