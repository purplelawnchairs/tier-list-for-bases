import { BasesAllOptions, BasesPropertyId, BasesViewConfig, Notice, Plugin } from 'obsidian';

import { ConfirmDeleteModal } from './modals';
import { DEFAULT_SETTINGS, PosterService, TierListSettings } from './posters';
import { TierListSettingTab } from './settings';
import { DEFAULT_TIERS } from './tiers';
import {
	DEFAULT_CARD_SIZE,
	DEFAULT_IMAGE,
	DEFAULT_TIER,
	DEFAULT_TMDB_ID,
	DEFAULT_YEAR,
	KEY_CARD_SIZE,
	KEY_DOWNLOAD,
	KEY_IMAGE,
	KEY_SHOW_IMAGES,
	KEY_SHOW_TITLES,
	KEY_SHOW_UNRANKED,
	KEY_TIER,
	KEY_TIERS,
	KEY_TMDB_ID,
	KEY_YEAR,
	MAX_CARD_SIZE,
	MIN_CARD_SIZE,
	TIER_LIST_VIEW_TYPE,
	TierListView,
} from './view';

/** The view writes to these properties, and only a note property can be written to. */
const noteOnly = (prop: BasesPropertyId) => prop.startsWith('note.');

function viewOptions(config: BasesViewConfig): BasesAllOptions[] {
	const downloadsOff = () => !config.get(KEY_DOWNLOAD);
	return [
		{
			type: 'property',
			key: KEY_TIER,
			displayName: 'Tier property',
			default: DEFAULT_TIER,
			placeholder: 'tier-list',
			filter: noteOnly,
		},
		{
			type: 'multitext',
			key: KEY_TIERS,
			displayName: 'Tiers, in order',
			default: DEFAULT_TIERS.slice(),
		},
		{
			type: 'toggle',
			key: KEY_SHOW_UNRANKED,
			displayName: 'Show unranked row',
			default: true,
		},
		{
			type: 'toggle',
			key: KEY_SHOW_IMAGES,
			displayName: 'Show images',
			default: true,
		},
		{
			type: 'property',
			key: KEY_IMAGE,
			displayName: 'Image property',
			default: DEFAULT_IMAGE,
			placeholder: 'image',
			filter: noteOnly,
		},
		{
			type: 'slider',
			key: KEY_CARD_SIZE,
			displayName: 'Card size',
			default: DEFAULT_CARD_SIZE,
			min: MIN_CARD_SIZE,
			max: MAX_CARD_SIZE,
			step: 10,
			instant: true,
		},
		{
			type: 'toggle',
			key: KEY_SHOW_TITLES,
			displayName: 'Show titles under images',
			default: false,
		},
		{
			type: 'toggle',
			key: KEY_DOWNLOAD,
			displayName: 'Download posters from TMDB',
			default: false,
		},
		{
			type: 'property',
			key: KEY_TMDB_ID,
			displayName: 'TMDB id property',
			default: DEFAULT_TMDB_ID,
			placeholder: 'tmdb-id',
			filter: noteOnly,
			shouldHide: downloadsOff,
		},
		{
			type: 'property',
			key: KEY_YEAR,
			displayName: 'Year property',
			default: DEFAULT_YEAR,
			placeholder: 'year',
			shouldHide: downloadsOff,
		},
	];
}

export default class TierListPlugin extends Plugin {
	settings: TierListSettings = DEFAULT_SETTINGS;
	posters: PosterService;
	/** Saves are chained so that posters finishing together cannot write out of order. */
	private saving: Promise<void> = Promise.resolve();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.posters = new PosterService(this.app, () => this.settings, () => this.saveSettings());
		this.register(() => this.posters.unload());

		const registered = this.registerBasesView(TIER_LIST_VIEW_TYPE, {
			name: 'Tier list',
			icon: 'lucide-list-ordered',
			factory: (controller, containerEl) => new TierListView(controller, containerEl, this.posters),
			options: viewOptions,
		});
		if (!registered) {
			console.warn('Tier List for Bases: Bases is not enabled in this vault, so the view was not registered.');
		}

		this.addSettingTab(new TierListSettingTab(this.app, this));

		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => void this.posters.onRename(file.path, oldPath))
		);
		this.registerEvent(this.app.vault.on('delete', (file) => void this.posters.onDelete(file.path)));

		this.addCommand({
			id: 'delete-downloaded-posters',
			name: 'Delete downloaded posters',
			callback: () => {
				const plan = this.posters.planDelete();
				if (plan.recorded.length + plan.unrecorded.length === 0) {
					new Notice('There are no downloaded posters to delete.');
					return;
				}
				new ConfirmDeleteModal(this.app, plan, (files) => void this.posters.deletePosters(files)).open();
			},
		});
	}

	/** Runs when a sync tool replaces data.json, so the poster record is not overwritten later. */
	async onExternalSettingsChange(): Promise<void> {
		await this.loadSettings();
	}

	private async loadSettings(): Promise<void> {
		const saved = ((await this.loadData()) ?? {}) as Partial<TierListSettings>;
		this.settings = {
			...DEFAULT_SETTINGS,
			...saved,
			// Copied, because these are changed in place and the defaults must not be.
			posters: { ...saved.posters },
			imageProperties: [...(saved.imageProperties ?? [])],
		};
	}

	saveSettings(): Promise<void> {
		const save = () => this.saveData(this.settings);
		this.saving = this.saving.then(save, save);
		return this.saving;
	}
}
