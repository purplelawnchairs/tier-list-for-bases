# Tier List for Bases

A custom [Bases](https://help.obsidian.md/bases) view for Obsidian. Each row is a tier, each
card is a note, and dragging a card to another row changes the tier property in that note.

I built it for ranking movies with their posters, but it works for any notes with a tier
property: books, games, restaurants, ideas.

![Tier list of invented films](tier_list_1.png)

## Install

The plugin needs Obsidian 1.11.4 or later, with the core **Bases** plugin turned on.

1. Build it with `npm install` and `npm run build`, or take the files from a release.
2. Copy `main.js`, `manifest.json` and `styles.css` to `.obsidian/plugins/tier-list-bases/` in
   your vault.
3. Turn on **Tier List for Bases** in **Settings → Community plugins**.

## Usage

Create a `.base` file, then pick **Tier list** from the view switcher in the Bases toolbar.

Notes are ranked from their frontmatter:

```yaml
---
tier-list: A
image: "[[poster.jpg]]"
---
```

- **Drag** a card to another row to change its tier. Escape, or a drop outside the rows,
  cancels.
- **Click** a card to open the note. Ctrl/Cmd-click or middle-click opens it in a new tab.
- **Right-click** a card for the **Move to tier** menu.
- **Keyboard:** Tab to a card, then Enter opens it and Space opens the menu.

Tiers match whatever the case and surrounding spaces, so `a` sits in row A. If the property is
a list, its first value counts, and moving the card replaces the list with the new tier.

Notes with no tier sit in **Unranked**. Dropping a card there empties the property and keeps
its key. A note whose tier matches none of the rows is shown in an **Other** row with its value
on the card, and is left as it is until you move it.

The order within a row is the Base's own sort. The Base's **group by** is ignored, because the
tiers are the grouping.

Changes are saved with Obsidian's own frontmatter editor, which tidies the whole block: YAML
comments and unusual spacing in a note's properties are lost the first time a card is moved.

## View options

| Option | Default | Purpose |
| --- | --- | --- |
| Tier property | `tier-list` | Property a card's row comes from, and that dragging changes |
| Tiers, in order | S, A, B, C, D, E, F | The rows, top to bottom. Any labels work |
| Show unranked row | on | Show notes that have no tier |
| Show images | on | Show each note's image, or only its title |
| Image property | `image` | Property holding the image |
| Card size | 100 | Card width in pixels |
| Show titles under images | off | Otherwise the title appears on hover |
| Download posters from TMDB | off | Show the **Fetch posters** button |
| TMDB id property | `tmdb-id` | Shown only while downloading is on |
| Year property | `year` | Used to match films. Shown only while downloading is on |

## Images

The image property can be a link (`"[[poster.jpg]]"`), an embed (`"![[poster.jpg]]"`), a link
with an alias, or a plain vault path (`Files/poster.jpg`). Images are shown whole, never
cropped. This needs no account and no connection.

Web addresses are not loaded. A note with one shows its title instead.

## Posters from TMDB

The plugin can download movie posters from [TMDB](https://www.themoviedb.org). This is off
until you turn it on for a view.

1. Create a free TMDB account and open its [API settings](https://www.themoviedb.org/settings/api).
2. In **Settings → Tier List for Bases**, add the **API Read Access Token**. It is the long
   one, not the 32-character API key.
3. Turn on **Download posters from TMDB** in the view options and press **Fetch posters**.

A film is matched by title and year. A match is accepted only when exactly one film has the
same title and was released within a year of the note's year. For anything else, including
notes with no year, you choose the film from a list. You can also open that list with **Choose
TMDB match** in a card's menu, or type the TMDB id into the note yourself.

- Posters go where your attachment setting puts them, named like `tmdb-movie-123.jpg`. Each is
  downloaded once, however many notes use it.
- An image of your own is never replaced.
- TMDB does not allow keeping its images for longer than 6 months. From 150 days, the button
  counts a poster as due for a refresh. After 180 days it is hidden until you refresh it.
- The command **Delete downloaded posters** moves them all to the trash and clears the image
  property on the notes that showed them.

The TMDB option is for **non-commercial use only**, under
[TMDB's terms](https://www.themoviedb.org/api-terms-of-use). Each person uses their own token.

## Templates

The [`templates`](templates) folder has files to copy into your vault:

| File | For |
| --- | --- |
| `Movie (Templates).md` | A movie note, for the core Templates plugin |
| `Movie (Templater).md` | The same note, for Templater |
| `Tier List Note.md` | Anything that is not a movie |
| `Movie Tier List.base` | A tier list of every note tagged `movie` |

The Base leaves out a folder called `templates`. If yours has another name, change it in the
Base's filters.

The plugin reads `tier-list` and `image`, and also `tmdb-id` and `year` when downloading is on.
It writes to `tier-list`, `image` and `tmdb-id`. The `movie` tag is only used by the Base's
filter. `watched`, `rating`, `genre`, `director` and `cast` are for you, and for sorting and
filtering.

## Mobile

Swipe to scroll as usual. To move a card, hold it until it lifts, then drag. Hold and let go
without moving to open the **Move to tier** menu. Tap to open the note.

## Privacy

The plugin contacts no server unless you turn on poster downloads. Then it contacts only TMDB,
and only when you press **Fetch posters**, open **Choose TMDB match**, or search or choose a
film there. Opening a Base never does.

TMDB is sent the film titles being looked up (taken from note names, or typed by you), the
years near the note's own when a title is common, TMDB ids, and your token. Nothing else from
your notes is sent. As with any website, TMDB also sees your IP address.

Your token is kept in Obsidian's secret storage, separately for each vault on each device, so
you enter it again on another device. The plugin's own settings file holds only the secret's
name.

## TMDB notice

This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.

## License

MIT
