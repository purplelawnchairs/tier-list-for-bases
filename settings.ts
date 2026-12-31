import { App, PluginSettingTab, SecretComponent, Setting } from 'obsidian';

import tmdbLogo from './assets/tmdb-logo.svg';
import type TierListPlugin from './main';

export const TMDB_NOTICE =
	'This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.';

export class TierListSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: TierListPlugin) {
		super(app, plugin);
	}

	// Obsidian 1.13 prefers getSettingDefinitions(), but display() is what 1.11 can run.
	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		// A plain sentence, as Obsidian asks for no heading that repeats the plugin's name. The
		// name has to be here, though: TMDB's logo below must be less prominent than it.
		containerEl.createEl('p', {
			text:
				'Tier List for Bases keeps its tiers, properties and card size in the view options of ' +
				'each Base. The settings here are only for downloading posters.',
		});

		const statusEl = createDiv({ cls: 'tier-list-setting-warning' });
		const showStatus = () => {
			const check = this.plugin.posters.checkToken();
			statusEl.setText(
				check.kind === 'api-key'
					? 'This is the shorter API key. TMDB lists two values: use the long one, called “API Read Access Token”.'
					: ''
			);
			statusEl.toggle(check.kind === 'api-key');
		};

		new Setting(containerEl)
			.setName('TMDB token')
			.setDesc(
				createFragment((fragment) => {
					fragment.appendText('The “API Read Access Token” from your ');
					fragment.createEl('a', {
						text: 'TMDB account',
						href: 'https://www.themoviedb.org/settings/api',
					});
					fragment.appendText(
						'. Obsidian keeps it in this device’s secret storage for this vault, so enter it again on your other devices.'
					);
				})
			)
			.addComponent((el) =>
				new SecretComponent(this.app, el)
					.setValue(this.plugin.settings.tokenSecret)
					.onChange(async (value) => {
						this.plugin.settings.tokenSecret = value ?? '';
						showStatus();
						await this.plugin.saveSettings();
					})
			);
		containerEl.appendChild(statusEl);
		showStatus();

		new Setting(containerEl)
			.setName('Poster size')
			.setDesc('The width to download. Posters already in the vault keep their size until they are refreshed.')
			.addDropdown((dropdown) =>
				dropdown
					.addOption('w154', '154 px (about 16 KB)')
					.addOption('w185', '185 px')
					.addOption('w342', '342 px')
					.setValue(this.plugin.settings.posterSize)
					.onChange(async (value) => {
						this.plugin.settings.posterSize = value;
						await this.plugin.saveSettings();
					})
			);

		const creditEl = containerEl.createDiv({ cls: 'tier-list-credit' });
		creditEl.createEl('img', { attr: { src: tmdbLogo, alt: 'TMDB' } });
		creditEl.createDiv({ text: TMDB_NOTICE });
	}
}
