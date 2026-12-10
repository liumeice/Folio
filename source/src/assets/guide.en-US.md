# Folio Guide

**Version** `1.1.0` · **Updated** 2026-12-10

Folio is a local Markdown reader for the Windows desktop. Open a folder and its Markdown documents become a complete library to browse; when you need to edit content, check tasks, insert tables, add reading bookmarks, export for sharing or translate into another language, everything happens inside the current document — no other tool required. The interface supports Simplified Chinese and English, following the Windows display language or switching manually.

> [!NOTE]
> This document serves both as the app's built-in guide and the repository's official manual. It never appears in a folder's directory tree — only in the Recent list. Like any other document, it supports reading, editing and full-text search.

<a id="toc"></a>

## Contents

| No. | Section | What it covers |
| :---: | :--- | :--- |
| 1 | [5-minute quick start](#s1) | Open a document, build a library, locate content, edit, save, translate and export |
| 2 | [Reading: folder library, Recent and tabs](#s2) | Reading entry points, tabs, bookmarks and in-place editing |
| 3 | [Locating: Outline, full-text search and reading progress](#s3) | Find content fast in long documents and get back to where you left off |
| 4 | [Editing: content changes, task lists and the save model](#s4) | Reading/Edit switching, editor tools, checkboxes and disk writes |
| 5 | [Inserting: right-click templates, callouts and emoji](#s5) | Insert common Markdown structures without memorizing syntax |
| 6 | [Tidying: source formatting and tree renaming](#s6) | Normalize source formatting, rename files and folders safely |
| 7 | [Appearance: theme, typography and line-break settings](#s7) | Adjust theme, fonts, paragraphs, line numbers and layout |
| 8 | [Exporting: HTML and PDF output](#s8) | Produce self-contained HTML and PDF files |
| 9 | [Translation: Markdown output in other languages](#s9) | Configure an endpoint, translate one document or the whole library, glossaries and failure handling |
| 10 | [Markdown syntax reference and examples](#s10) | Common GFM constructs and how Folio renders them |
| 11 | [Shortcut overview](#s11) | Quick reference by file, navigation, editing and search |
| 12 | [FAQ and local data notes](#s12) | Frequent questions, automatic updates, logs, where data lives, recovery limits |
| 13 | [Three hands-on exercises](#s13) | Chain reading, tidying and sharing with three small tasks |

> [!TIP]
> **First time here?** Read sections `1 → 2 → 3` in order; once the UI feels familiar, jump straight to "Editing", "Exporting" or "Shortcuts" as the task demands.

---

<a id="s1"></a>

## 1. 5-minute quick start

A first session takes just a few steps: open a library, pick a document, locate content, edit and save, translate, then export and share. Run through the basics first, then dig into the rest as needed.

### 1.1 First-run walkthrough

1. **Open a library**: click "Open Folder" and choose a local directory of Markdown files (for example `D:\notes`).
2. **Pick a document**: the directory tree builds automatically on the left; click any `.md` file to start reading.
3. **Locate content**: jump between sections with the Outline panel on the left; press `Ctrl+F` for full-text search.
4. **Edit and save**: press `Ctrl+E` to enter Edit mode when you need changes, then `Ctrl+S` to save.
5. **Translate**: configure an endpoint under Settings → Translation, then click Translate in the toolbar or choose Document → Translate as…; the translation is saved alongside and the source stays untouched.
6. **Export and share**: export an HTML or PDF file in one click from the File menu when it's time to share.

You can also drag `.md` files or a whole folder straight into the window: files open individually, folders become a library. After installation, double-clicking `.md`, `.markdown` or `.txt` files, or opening a `folio://` deep link, also hands them to Folio. The built-in welcome document opens on first launch.

> [!TIP]
> If you only want to read for now, steps 1–3 are enough; steps 4–6 come into play when you edit, translate or share.

### 1.2 High-frequency actions at a glance

| Goal | How |
| :--- | :--- |
| Browse a set of documents by directory | Choose "Open Folder" → click the directory tree on the left |
| Open a single document | `Ctrl+O`, or drag the file into the window |
| Get back to a document you read | The Recent panel on the left |
| Jump to a specific section | Click the Outline on the left, or press `Alt+↑` / `Alt+↓` |
| Search for a keyword | `Ctrl+F` or `Ctrl+K` |
| Edit content / check tasks | `Ctrl+E` to enter Edit; task items toggle with a click; press `Ctrl+S` when done |
| Annotate an important passage | Select text → right-click "Add bookmark" → write a note and save |
| Translate the document / whole library | Translate in the toolbar or Document → Translate as…; choose the scope in the dialog |
| See every shortcut | `Ctrl+/` |

[↑ Back to contents](#toc)

---

<a id="s2"></a>

## 2. Reading: folder library, Recent and tabs

This section explains how the folder library differs from Recent, plus tabs and reading helpers.

### 2.1 Open Folder vs. Recent

They are independent features with different use cases and no shared logic:

| Aspect | Open Folder | Recent |
| :--- | :--- | :--- |
| Core purpose | Browse a group of documents by directory structure | Quickly revisit documents you have opened |
| Trigger | You pick a folder and the scan completes | Every document open is recorded automatically |
| Scope | All Markdown documents in the chosen folder and its subfolders | Every document you have opened, regardless of directory |
| Interaction | Opening a single file does not add it to the current tree | Saving a document never changes which folder tree it belongs to |

> [!NOTE]
> **Example scenario**: first open `D:\notes` as your library, then separately open `D:\tmp\a.md`. The file `a.md` shows up in Recent but never joins the `D:\notes` directory tree.

More notes:

- Only one folder can be open at a time; opening a new folder replaces the current library.
- Opening a folder only reads and scans — source files are never modified, moved or copied. Use the refresh button next to the library path to rescan at any time.
- `.md`, `.markdown` and `.txt` are supported; batch opens are capped at 100 files.
- Reading handles UTF-8, GBK/GB18030 and UTF-16 LE/BE encodings; saving writes back in the original encoding, and the status bar shows the current one. UTF-16 without a BOM and pure CJK content cannot be reliably endian-detected; keep the BOM when saving.
- The built-in welcome page and guide belong to no library — they only appear in Recent.

### 2.2 Managing tabs

- Opening a new document adds a tab automatically; reopening the same path just activates the existing tab — no duplicates.
- Click a tab to switch; close tabs with `Ctrl+W`, a middle-click, or the tab's close button.
- Closing the last tab returns you to the blank view; it never deletes files on disk or clears the Recent list.
- Tabs with unsaved changes show an unsaved marker; closing one asks for confirmation first.
- After a file is renamed, its tab follows the new path automatically — no duplicate tab is created.
- On launch, Folio restores the whole set of tabs that was open last time, including the active tab. If you closed every tab before quitting, the next launch starts empty.

### 2.3 Reading helpers

- `Ctrl + mouse wheel`: zoom the reading area's body text in / out.
- `Home`: jump to the top of the document; `Alt+↑` / `Alt+↓`: previous / next section.
- Every code block has a copy button in its top-right corner and shows its language label.
- A single image is centered by default; consecutive images automatically form an image row that stays side by side. Click an image to zoom it.
- External links open in your system's default browser — Folio's main window never navigates to the web. Relative links to local `.md` documents open inside Folio.
- The reading view can show source line numbers on the left (on by default; turn it off in Settings) to help you compare against the editor.
- Hovering the left edge of a block reveals a pencil; click it to jump straight into editing at that line.
- Callouts written as `> [!NOTE]-` / `> [!NOTE]+` can be folded; click the title to expand or collapse them.
- A thin progress bar at the top and the status bar show the reading percentage. Reading position is saved every time you leave a document; reopening it returns to where you left off.

### 2.4 In-place editing and the reading-view context menu

- Hover the left gutter of a paragraph, list item, table row or code line and a pencil appears; click it to enter Edit mode at the start of that line. The line number is highlighted and Folio shows "Jumped to line N".
- You can also right-click the body text and choose "Edit here", which behaves the same as the pencil.
- The reading-view context menu also offers: Add bookmark, Copy selection, Search selection and Reveal in folder.
- "Copy selection" copies only the selected text and preserves its line breaks; it is disabled when nothing is selected. "Search selection" fills the selected text into the full-text search panel.
- The menu is clamped inside the window; press `Esc`, click elsewhere or start scrolling to close it.
- The "Show edit pencil on hover in reading view" setting only controls the hover pencil. Turning it off leaves the right-click "Edit here" entry and `Ctrl+E` unaffected.

### 2.5 Reading bookmarks

- Select body text, right-click and choose "Add bookmark", write a note and save. A bookmark records the selected text, its section and its line so it can be relocated after the document changes.
- The "Bookmarks" panel on the left lists every bookmark in the current document; click to jump, hover to edit or delete.
- A single line can hold multiple bookmarks; hover a bookmark marker in the body to see its note and selected text, and a count badge appears when a line has several.
- When editing a bookmark the input is focused automatically: `Esc` cancels, `Ctrl+Enter` saves, and the trash icon deletes it directly.
- Bookmarks live in a `.mk` file next to the document — `notes.md` → `notes.mk`, `notes.markdown` → `notes.markdown.mk`, `notes.txt` → `notes.txt.mk` — never inside the Markdown body. Copy or move the `.mk` file together with the document.
- Renaming a document renames its bookmark file too; "Save As" copies the bookmarks to the new location. If the content changes enough that a position cannot be matched exactly, the bookmark is marked "Position may have changed" or "Dead bookmark".
- Legacy `.bmk` files are still readable; new saves always write `.mk`.

[↑ Back to contents](#toc)

---

<a id="s3"></a>

## 3. Locating: Outline, full-text search and reading progress

Long documents should not be scrolled through by hand. The Outline, full-text search and reading progress answer "find it by structure", "find it by keyword" and "get back to where I was".

### 3.1 Outline navigation

- The Outline builds a hierarchy from the document's `h1`–`h6` headings; only the first level is expanded by default.
- The section you are reading is highlighted automatically; jumping to a section expands its ancestors.
- Expand all / collapse all with one click; switching documents does not carry over the previous fold state.
- Inside the Outline, use `↑` / `↓` to move, `←` to collapse or go to the parent, `→` to expand or enter the first child, and `Enter` / Space to jump.
- The same outline powers section jumps, PDF bookmark generation and reading-position restore.

> [!NOTE]
> **Example scenario**: while reading a long README, click the "Installation" section, then "Configuration"; the highlighted entry follows the body scrolling in sync — no manual locating needed.

### 3.2 Full-text search

- Open the search panel with `Ctrl+F` or `Ctrl+K`.
- By default it searches every registered document; use the button to the right of the search box to switch to the current document only. If the current document has unsaved changes, its in-memory content is searched.
- One- and two-character Chinese terms match exactly; queries of three characters or more use the full-text index for speed.
- Results show the owning document, the section and the matched snippet; clicking a result jumps straight there, and `F3` / `Shift+F3` cycle through multiple hits.
- A single query returns at most 200 hits; short queries use a character bitmap prefilter instead of scanning every document's body.
- `Esc` closes the panel and clears the keyword highlights.

> [!NOTE]
> **Example scenario**: search for `task_parts` and jump from the result list straight to the "Task lists" section; press `F3` again to move to the next occurrence.

### 3.3 Reading progress and restore

- Every document keeps its own reading position; they never interfere.
- Restore prefers the "section + source-line offset within the section" calculation, which stays accurate as the layout shifts.
- The "Restore last document on startup" setting is on by default; turn it off for an instant empty start.
- On launch, Folio restores the whole tab set that was open last time. A page refresh or WebView reload also restores the current session — it is not mistaken for a cold start.
- After an abnormal exit, opening the same document again offers to restore an unsaved draft that is newer than the file on disk.

[↑ Back to contents](#toc)

---

<a id="s4"></a>

## 4. Editing: content changes, task lists and the save model

Reading and Edit share the same document. Understanding the boundary — in particular when a checkbox actually reaches the disk — prevents surprises.

### 4.1 Reading / Edit mode switching

- `Ctrl+E` toggles between Reading and Edit mode in one keystroke.
- `Ctrl+N` creates a document in an internal draft first; the first save asks for a file name and folder. Cancelling before saving writes nothing to the folder you choose.
- The editor is built on CodeMirror: syntax highlighting, line numbers, code folding, soft wrapping, bracket auto-closing and input completion.
- The left side of the editor bar has Word-style undo / redo buttons: click to step once, or click the dropdown arrow to open the operation history and jump several steps back or forward.
- The bar also has indent, outdent and format buttons: with a selection they act on the selected lines; without one, indent acts on the current line and format acts on the whole document.
- The eye icon at the right of the editor bar turns the live split preview on or off.
- `Tab` inserts a tab character; select multiple lines and press `Tab` / `Shift+Tab` to indent / outdent the whole block.
- `Ctrl+M` moves the focus back to the navigation area.
- Tabs with unsaved changes show an unsaved marker; closing a tab, switching documents or quitting asks you to save first.

### 4.2 Task lists: checking requires a manual save

In Reading mode you can click task checkboxes directly. Checking only changes the in-memory state and marks the document unsaved — **nothing is written to disk yet**; press `Ctrl+S` when you are sure the change should stick.

```markdown
- [ ] Write the release notes
- [x] Finish the regression test
```

In preview reading (switching back to the reading view during an editing session) you can also check tasks directly: the change goes into the editor draft, can be undone with `Ctrl+Z` in one step, and is still not written to disk automatically.

> [!IMPORTANT]
> Task checkboxes change memory only — they never auto-write to disk. Close or discard without saving and the file on disk stays exactly as it was.

> [!NOTE]
> **Example scenario**: while reading a project README you check "Write the release notes"; the status line shows an unsaved hint. After `Ctrl+S`, open the source file in Notepad and `[ ]` has become `[x]`. If you discard instead, the file on disk is untouched.

### 4.3 Save, discard and file conflicts

- `Ctrl+S` saves the current document; pending checkbox changes from Reading mode go out with it.
- `Ctrl+Shift+S` saves as a new file: the content goes to the new path, the tab switches to it and the original file stays untouched; bookmarks are copied to the new location.
- Discarding restores the in-memory content to the latest disk state and clears the unsaved marker.
- Before saving, the file's modification time is verified; if an external program changed the same file, Folio asks whether to reload or overwrite.
- After a save, the search index, document outline and statistics update automatically. A failed save is reported explicitly and never silently overwrites the file.
- Edits are snapshotted into a local draft after a short debounce; if the app exits abnormally, opening the document again can restore the unsaved draft.

### 4.4 Live split preview

- Click the eye icon in the editor bar to split the editor: source on the left, a read-only preview on the right.
- The preview updates as you type (about 140 ms debounce) and scrolls in both directions in sync with the source, so you can check the rendered layout side by side.
- Links in the preview open in your system browser; code-block copy buttons work normally.
- The preview is a layout reference while editing — it does not show the edit pencil or bookmark flags, and tasks cannot be checked there. Return to the editor or save and use the reading view instead.
- Click the eye icon again to close the split and return to single-column editing.

### 4.5 External changes and reloading

- When the current document changes in Explorer or another program, an action card titled "File changed externally" appears at the top of the window. Folio never refreshes the body automatically.
- Once you are sure the disk version is right, click "Reload" to load the latest version; choose "Later" to leave it for now.
- If you have unsaved changes, a conflict dialog appears before reloading: "Reload (discard changes)" or "Keep my changes".
- Your reading position is preserved across a reload; reloading while in Edit mode replaces the whole buffer with the disk content and clears the undo history.
- If the file was deleted or renamed, the banner guides you to save the current content as a new file.
- You can also reread the current file at any time from Document → Reload Document.

[↑ Back to contents](#toc)

---

<a id="s5"></a>

## 5. Inserting: right-click templates, callouts and emoji

The editor's right-click menu turns common Markdown structures into clickable templates — insert tables, code blocks, task lists, callouts and emoji without memorizing syntax.

### 5.1 The editor right-click menu

Right-click inside the editor to insert common Markdown structures fast:

| Group | What you can insert |
| :--- | :--- |
| Clipboard | Cut, copy, paste, delete selection, select all |
| Inline | Bold, italic, strikethrough, inline code, link |
| Lists | Bulleted list, numbered list, task list; repeated clicks append items |
| Blocks | Quote, table, heading, code block, callout, image, link, divider, YAML header |
| Emoji | Grouped emoji picker panel |

More notes:

- Tables pick their size from a visual "columns × rows" grid.
- Code block languages are grouped: general, frontend, backend, data, scripting, diagrams, other.
- Lists keep numbering and indentation consistent as you append; tables, code blocks, callouts and dividers get blank lines around them automatically.
- The YAML header is always inserted at the very top; if the document already starts with front matter it is not inserted twice.
- The top-level menu anchors to the cursor and submenus position relative to their parent item; near the window's right or bottom edge they flip or clamp automatically.
- Every insertion can be undone as one step with `Ctrl+Z`; the menu only changes the editor buffer — it never saves to the file by itself.

### 5.2 Callout blocks

Choose "Callout" in the right-click menu to insert one of the five GitHub-style alert blocks. Syntax example:

```markdown
> [!NOTE]
> This is a supplementary note.

> [!WARNING]
> Pay special attention here.
```

Supported types and when to use them:

| Type | When to use |
| :--- | :--- |
| `NOTE` | Explanations, supplementary information |
| `TIP` | Usage tricks, optimization advice |
| `IMPORTANT` | Key facts, need-to-know points |
| `WARNING` | Risk reminders, cautions |
| `CAUTION` | High-danger operations, severe warnings |

Inserting into a selection turns the selected lines into a quote and prepends the type line; inserting at an empty cursor generates a blank template.

Callouts support two extended forms:

```markdown
> [!TIP] Custom title
> The title can live on this line.

> [!NOTE]-
> Collapsed by default; click the title to expand.
```

`[!NOTE]-` means collapsed by default and `[!NOTE]+` means expanded by default; click the title to toggle. Without `+` / `-`, a callout is always expanded.

### 5.3 Emoji

Choose "Emoji" in the right-click menu to open the picker:

- Eight groups — "Status & results / Tips & notes / Sections & structure / Development / Version & flow / Collaboration & review / Emphasis & media / Everyday extras" — with 105 commonly used emoji built in.
- Clicking inserts the Unicode character by default (`🚀`); the top-right toggle switches to shortcode format (`:rocket:`).
- Hover an entry to see its shortcode name and typical scenario.

The reading view supports the full GitHub gemoji shortcode set (about 1,900 entries), not just the 105 in the picker. Unknown shortcodes stay literal, just as they do on GitHub; if the local emoji font lacks a glyph, the shortcode is kept instead of showing a tofu box. Example:

```text
Release status: :white_check_mark: approved
```

### 5.4 Code block language support

- Code blocks show a language label and a one-click copy button.
- The language panel spans 7 groups and 24 common languages; "no language" and plain-text modes are available too.
- Choosing MathJax inserts a fence tagged `mathjax`, rendered as math just like `math`; Mermaid fences render as diagrams.

Backtick fence example:

```js
const answer = 42;
console.log(answer);
```

Tilde fences are equivalent:

````markdown
~~~js
const x = 1;
~~~
````

[↑ Back to contents](#toc)

---

<a id="s6"></a>

## 6. Tidying: source formatting and tree renaming

This section covers cleaner source formatting and safe in-place renaming of files and folders in the directory tree.

### 6.1 Auto-format source

Run it from the Document menu ("Auto-Format Source") or press `Shift+Alt+F`; you can also click the format button in the editor bar — with a selection it formats only the selected text, otherwise the whole document.

Formatting performs these edits:

- Add missing spaces after heading markers, list markers, task markers and quote markers.
- Collapse consecutive blank lines into one; trim whitespace around table cell content.
- When the header and delimiter rows of a table disagree in column count, the block is left as plain text so later headings and lists are not swallowed.
- Code block language names are lowercased; an unclosed code fence is closed at end of file.
- Content inside code blocks, indented code, math blocks, HTML blocks and the file's front matter is left untouched.
- An unclosed `$$` math block is only reported — the closing position is never guessed.

Before/after example:

```markdown
##Heading
-item
- [x]done
>quote
```

After formatting:

```markdown
## Heading
- item
- [x] done
> quote
```

> [!WARNING]
> Formatting only changes the editor buffer; nothing is written to disk. Undo the whole step with `Ctrl+Z`, and press `Ctrl+S` once you are happy. Running it from Reading mode switches to Edit automatically so you can inspect and undo the result.

### 6.2 Renaming in the directory tree

- Right-click a file or folder in the tree, or select it and press `F2`, to rename in place.
- Files open with the base name selected; folders open with the full name selected.
- Press `Enter` or click elsewhere to commit; press `Esc` to cancel.
- Names are validated automatically: empty names, illegal characters, trailing characters, length, extension, duplicates and directory existence.
- After a rename, the file on disk, the directory tree, open tabs, Recent entries, the search index and reading progress all stay in sync; the document's `.mk` bookmark file is renamed with it.
- Renaming a folder renames the whole subtree, moving the paths of all documents, tabs and bookmark files inside it.

> [!NOTE]
> **Example scenario**: rename `notes\old.md` to `notes\release.md`; the already-open tab follows the new path without reopening. Cancel or fail, and the original name stays put.

[↑ Back to contents](#toc)

---

<a id="s7"></a>

## 7. Appearance: theme, typography and line-break settings

Click the settings button in the title bar, or use the View menu, to open Settings. There are five groups with 16 items:

| Group | Adjustable items |
| :--- | :--- |
| Appearance | Theme, accent color, interface language, restore last document on startup, reading-view edit pencil, reading-view source line numbers |
| Fonts | Serif / sans-serif body font, body text size |
| Paragraph | Line height, letter spacing, paragraph spacing, alignment, line breaks within paragraphs |
| Layout | Maximum page width |
| Code & Tables | Code font size, table density |

More notes:

- Three themes are built in: dark, light and eye-friendly sepia; first launch defaults to light with the Stone Blue accent.
- Twelve accent colors; some adapt automatically to the light and dark theme.
- Interface language offers System / Simplified Chinese / English. Switching applies immediately, and the built-in welcome page and guide switch language too (copies you have edited are never overwritten).
- Every change applies immediately and saves itself; settings can be imported or exported at the top and restored to defaults at the bottom.
- Cancel rolls back changes made since the panel was opened; OK simply closes it (changes are already saved).
- At the very bottom, "Clear local database" deletes only the index, Recent entries, reading positions and settings — never Markdown files on disk. A confirmation shows the database path, size and document count first.

### 7.1 Show line breaks within paragraphs

This switch is on by default: every line break inside a paragraph is shown as-is (Typora-style).

Given the source:

```text
First line
Second line
```

The default display is:

```text
First line
Second line
```

Turn "Show line breaks within paragraphs" off to follow the GFM/CommonMark standard, where a single line break inside a paragraph collapses to a space:

```text
First line Second line
```

Caveats:

- The switch only changes the display; source files are never modified.
- HTML / PDF export follows this setting.
- Pure image lines and badge-like paragraphs are unaffected — they always stay side by side and wrap only when too wide.

[↑ Back to contents](#toc)

---

<a id="s8"></a>

## 8. Exporting: HTML and PDF output

Folio exports the current document as a self-contained HTML or PDF file; images, tables, footnotes and heading bookmarks are preserved as closely as the reading view shows them.

### 8.1 HTML export

- The current document becomes a standalone HTML file with a built-in lightweight stylesheet.
- Local images referenced in the body are copied into an `images/` folder next to the HTML; remote images are downloaded automatically.
- The exported HTML does not depend on Folio — open it in any browser.
- Soft-break settings, table wrapping and alignment, footnotes and image rows all match the reading view.
- The exported HTML is tagged with the body's detected language; if no language can be detected it falls back to the current UI language.

### 8.2 PDF export

- The current reading view exports as an A4 PDF file; unsaved content currently shown in the reading view is included.
- Page margins: 15 mm top/bottom, 12 mm left/right.
- The page background follows the current theme — no fixed black border.
- Title bar, sidebar, status bar and overlays are excluded from the PDF.
- Collapsed callout blocks expand automatically for printing.
- `h1`–`h6` headings generate the PDF outline bookmarks.
- Before exporting a long document, Folio waits for body and diagram rendering to finish so nothing is cut short.
- Image rows and badge paragraphs stay side by side in the PDF; table wrapping and alignment are fully preserved.

> [!NOTE]
> The icon in front of each PDF bookmark is drawn by your PDF reader's own UI — it is not part of what Folio exports.

[↑ Back to contents](#toc)

---

<a id="s9"></a>

## 9. Translation: Markdown output in other languages

This chapter explains how to configure a translation endpoint and translate the current document or the whole "Open Folder" library. Only translatable text is sent; Markdown structure, code blocks, link targets, image paths and formulas are preserved by Folio, and the source is never overwritten.

### 9.1 Configure a translation endpoint

Open Settings → Translation and choose one of three modes:

| Mode | Best for | What you need |
| :--- | :--- | :--- |
| External LLM | Technical docs, long sentences and terminology | A vendor API key; fetch the model list after configuring |
| Translation engine | Everyday reading and long text, billed per character | A DeepL / Google / Microsoft / Baidu / Youdao key; keyless Google works without one |
| Local Ollama | Content must not leave this machine | Ollama running locally with a model such as qwen3 or llama |

- External LLM presets cover 20 vendors including OpenAI, DeepSeek, Qwen, Kimi, Zhipu, Gemini, Claude and Azure. Each vendor keeps its own address, model and parameters, so switching does not lose settings.
- Enter the address and API key, then click "Test connection"; a successful test saves the configuration automatically.
- Saved keys are shown only as a mask with the first and last 4 characters. The plaintext lives only in Windows Credential Manager and is never included in settings export.
- Before using a cloud endpoint, Folio asks for confirmation to send translatable text to that host. Local addresses and Ollama do not show this prompt.

### 9.2 Translate the current document

1. Open the document, then click Translate in the toolbar or choose Document → Translate as….
2. Keep the scope on "Current document" and choose the target language.
3. Choose where to save: "Same folder" by default, or "Other folder" with relative structure preserved.
4. Optionally enable "Translate front matter" or "Open the new document when done".
5. Click "Start translation". While running, the dialog shows file/chunk progress, total elapsed time and current-file time; cancel at any time and completed files stay on disk.
6. When done, open the new document or the output folder. Failed items show an error code and reason, with a "Retry failed" action.

Translations are named `original.<language-tag>.md` by default, for example `guide.md → guide.en.md`; switch to the language name in Settings if you prefer `guide.English.md`. The source is never overwritten.

### 9.3 Translate the whole "Open Folder" library

1. Open a folder on the left to build a library.
2. Open any document in it, open the translation dialog and choose the "Open Folder" scope.
3. The dialog shows the library root path, file count, total words and estimated chunks; confirm the target language and output location, then start.

- The scope is the library root opened on the left plus all its subdirectories — not the subdirectory containing the current document.
- Limits: 20,000 Markdown files, 10 MB per file, with no total-size cap.
- Batch translation skips existing translations in the same language by default; if conflicts are found before starting, choose auto-numbering, overwrite or skip.
- Each file is written atomically as soon as it finishes; one failed file does not block the rest.

### 9.4 Output, naming and conflicts

| Setting | Behavior |
| :--- | :--- |
| Same folder | The translation is written next to the source with a language marker in the name |
| Other folder | All translations go to the chosen folder; "Preserve relative structure" recreates the source hierarchy |
| Auto-number | Add a number when a translation with the same name exists; never overwrite silently |
| Ask | Ask once before starting how to handle existing translations |
| Overwrite | Replace only translation files, never the source; a second confirmation is required |

### 9.5 Glossaries and advanced options

At the bottom of Settings → Translation you can configure:

- **Glossary**: one "source=target" pair per line, or import CSV / JSON; imported entries take priority over manual lines. The glossary is sent with each chunk so the model follows the required terms.
- **Custom prompt**: leave empty to use the built-in template; otherwise add requirements such as "for developers, keep English technical terms".
- **Chunk size**: 1000 characters by default; adjust for the model's context window.
- **Concurrency**: 1–8; 2 is recommended for cloud endpoints, 1 for Ollama.
- **Timeout and retries**: the default total request timeout is 600 seconds; a failed chunk is retried up to 3 times before the file is marked failed.

### 9.6 Failures, cancellation and privacy

- Failed files list an error code, a readable reason and a redacted response summary. Common causes are an invalid key, quota/rate limits, a model response that does not preserve placeholders, or a network timeout.
- Cancel aborts the in-flight request immediately and writes no new files; completed files remain on disk and can be retried later.
- Cloud translation sends only translatable text and structure placeholders. Code blocks, URLs, file paths, image targets and formulas stay local. Use Ollama when fully offline operation is required.

[↑ Back to contents](#toc)

---

<a id="s10"></a>

## 10. Markdown syntax reference and examples

Folio renders against the GitHub Flavored Markdown baseline, with inline and block parsing aligned to CommonMark 0.31.2, so GitHub READMEs, technical docs and ordinary notes all read correctly out of the box. Beyond standard GFM it supports footnotes, YAML front matter, GitHub-style callouts and gemoji shortcodes.

> [!TIP]
> The fenced code blocks in this section show syntax examples. When an example itself contains fences, a longer outer fence wraps it so nothing closes early.

### 10.1 Headings, lists and tasks

```markdown
# Heading level 1

## Heading level 2

- Bulleted item
- Another bulleted item

1. Numbered item
2. Another numbered item

- [ ] Unfinished task
- [x] Completed task
```

Nested numbered lists support hierarchical numbering:

```markdown
1. Chapter one
   1. Section one
   2. Section two
2. Chapter two
```

The reading view can display these as parent-chain numbers like `2.1`, `2.2`; a literal `2.1.` in the text is not mistaken for a list marker.

### 10.2 Tables: alignment and in-cell breaks

```markdown
| Left | Center | Right |
|:---|:---:|---:|
| A | B | C |
| first line<br>second line | note | 123 |
```

- `:---` means left-aligned, `:---:` centered, `---:` right-aligned.
- `<br>` inside a cell renders as a real line break.
- When the header and delimiter rows disagree in column count, the block is not parsed as a table.

### 10.3 Code blocks

````markdown
```js
const answer = 42;
console.log(answer);
```
````

Tilde fences are supported as well:

````markdown
~~~text
plain text block
~~~
````

Code blocks get a language label, syntax highlighting and one-click copy; Markdown syntax inside code is never re-parsed.

### 10.4 Links and reference definitions

Inline link:

```markdown
[Folio project](https://github.com/liumeice/Folio)
```

Reference link:

```markdown
[Folio project][folio]

[folio]: https://github.com/liumeice/Folio
```

The last line is a link reference definition: the reading view never shows it directly — it only supplies the URL to the reference above. When a definition line appears as body text, the usual causes are a missing blank line before it, it being indented into a code block, or malformed syntax.

### 10.5 Footnotes

```markdown
Folio supports footnotes[^1].

[^1]: This is the footnote content.
```

The reading view renders `[^1]` as a superscript, collects footnote definitions at the end of the document, and adds a `↩` back-link; the back anchor stays on the same line as the footnote text.

### 10.6 Front matter

Recognized only at the very start of the file:

```yaml
---
title: Example Document
tags: [gfm, folio]
---
```

The reading view renders it as a metadata card; the same block placed mid-document is not parsed as front matter.

### 10.7 Images and image rows

```markdown
![Single image](images/single.png)

![Badge A](images/a.svg)
![Badge B](images/b.svg)
```

- A single image is centered by default.
- Consecutive images automatically form an image row and sit side by side, wrapping only when wider than the page.
- Image rows are unaffected by the "Show line breaks within paragraphs" switch.

### 10.8 Hard and soft line breaks

Hard break (forced):

```text
First line  
Second line
```

Two trailing spaces on the first line make the reading view show two lines.

```text
First line\
Second line
```

A trailing backslash produces a hard break as well.

Soft break (plain line break):

```text
First line
Second line
```

By default it collapses to a space; with "Show line breaks within paragraphs" on it renders as two lines.

### 10.9 HTML comments and safe tags

```html
<!-- This is a comment; the reading view hides it -->
```

- HTML comment blocks never show in the reading view.
- Raw HTML passes through a security sanitizer; scripts, dangerous attributes and unsupported tags are never executed.
- Tags such as `script`, `iframe`, `style` and `textarea` are handled by the tag filter — shown as literal text or blocked outright.

[↑ Back to contents](#toc)

---

<a id="s11"></a>

## 11. Shortcut overview

You do not need to memorize them all — come back to the right category when you need it.

### 11.1 Files and tabs

| Shortcut | Function |
| :--- | :--- |
| `Ctrl+N` | New document |
| `Ctrl+O` | Open document |
| `Ctrl+S` | Save the current document |
| `Ctrl+Shift+S` | Save As |
| `Ctrl+W` | Close the current tab |
| `Ctrl+Q` | Quit Folio |

### 11.2 Reading and navigation

| Shortcut | Function |
| :--- | :--- |
| `Ctrl + mouse wheel` | Zoom the reading area in / out |
| `Alt+↑` / `Alt+↓` | Previous / next section |
| `Alt+←` / `Alt+→` | Back / forward |
| `Home` | Jump to the top of the document |

### 11.3 Editing and tidying

| Shortcut | Function |
| :--- | :--- |
| `Ctrl+E` | Switch between Reading and Edit mode |
| `Ctrl+Z` | Undo editing (editor only) |
| `Ctrl+Y` / `Ctrl+Shift+Z` | Redo (editor only) |
| `Tab` / `Shift+Tab` | Indent / outdent in the editor |
| `Ctrl+M` | Move focus back to navigation |
| `F2` | Rename a file or folder in the tree |
| `Shift+Alt+F` | Auto-format source |
| `Ctrl+Enter` | Save a bookmark note (inside the bookmark editor) |

### 11.4 Search and overlays

| Shortcut | Function |
| :--- | :--- |
| `Ctrl+F` / `Ctrl+K` | Full-text search |
| `F3` / `Shift+F3` | Next / previous search hit |
| `Ctrl+/` | Open the shortcut overview |
| `Esc` | Close overlays, clear highlights or discard edits |

[↑ Back to contents](#toc)

---

<a id="s12"></a>

## 12. FAQ and local data notes

Frequent questions first; where local data lives, how to back it up, and what recovery covers are here too.

### 12.1 Why is the link definition line missing?

That is expected. The following lines are link reference definitions — they are never rendered in the reading view:

```text
[01]: https://example.com
[02]: images/a.png
```

They exist to supply the target for reference-style links like `[text][01]`. If a definition line shows as body text, check whether it is indented, missing a blank line before it, or backslash-escaped.

### 12.2 I checked a task — why did the source file not change?

Folio's checkboxes update memory and set the unsaved marker first; nothing reaches disk until you press `Ctrl+S`. This design keeps stray clicks from editing files behind your back.

### 12.3 Why do line breaks inside a paragraph sometimes merge?

Folio shows every line break inside a paragraph by default because "Show line breaks within paragraphs" is on. To follow the GFM/CommonMark standard and collapse a single line break inside a paragraph into a space, turn that switch off in Settings.

### 12.4 Can the icon in front of PDF bookmarks be removed?

That icon is drawn by the PDF reader itself — it is not part of Folio's exported content, and no Markdown source or export parameter can remove it.

### 12.5 Where local data is stored

Default location on Windows:

```text
%APPDATA%\app.folio.desktop\folio.db
```

The same directory also contains `folio.db-wal`, `folio.db-shm`, `drafts\`, `guide.md` and `welcome.md`. Before backing up, quit Folio first, then copy `folio.db`, `folio.db-wal` and `folio.db-shm` together.

Runtime and crash logs live in the local application data directory:

```text
%LOCALAPPDATA%\app.folio.desktop\logs\
```

Logs rotate at 10 MB and keep 7 files; a crash also writes a `crash-*.log`. Use Help → About → "Open log folder" to find them.

> [!TIP]
> Exit Folio before copying — a live database can copy out as an incomplete file. Markdown files, `.mk` bookmark files and images are not in the app data directory; back them up with the document folder.

### 12.6 Where are bookmarks stored?

Reading bookmarks live in a `.mk` file with the same name next to the document (for example `notes.md` → `notes.mk`). They are never written into the Markdown body and do not go into the app database. When copying, moving or sharing a document, take the `.mk` file with it; copying only the `.md` leaves the bookmarks behind. Legacy `.bmk` files are still readable for compatibility.

### 12.7 What is restored after a refresh or crash?

Folio restores the whole set of tabs that was open last time, returns to the active tab and each document's reading position. If you closed every tab before quitting, the next launch starts empty. A page refresh or WebView reload restores the current session too.

Edits are snapshotted into a local draft; after an abnormal exit, opening the same document again offers to restore it. Checkbox changes made in Reading mode are not part of that draft and may be lost after a refresh or crash, so press `Ctrl+S` for important changes.

### 12.8 How do I check for updates?

Folio 1.0.0 and later checks automatically: about 30 seconds after launch, then at most once every 24 hours. A new version is announced at the top of the window. You can also open Help → About and click "Check for updates" to check, download and restart manually.

Update packages are verified with minisign signatures, and network failures or offline use never interrupt reading. Versions 0.3.1.x and earlier have no built-in updater — install 1.0.0 manually once, and later versions update automatically.

### 12.9 What should I include in a bug report?

Include the Folio version (shown in About), your Windows version, reproduction steps or a minimal Markdown file, and a redacted log excerpt from About → Open log folder. A `crash-*.log` from the failure is especially useful.

### 12.10 How do I clear local data?

Open Settings, scroll to the bottom and click "Clear local database". The confirmation shows the database file name, size and registered document count; confirming deletes the index, Recent entries, reading positions and settings, then reloads the UI. It never deletes Markdown files, images or `.mk` bookmarks on disk.

[↑ Back to contents](#toc)

---

<a id="s13"></a>

## 13. Three hands-on exercises

Chain the full "read → change → keep reading" loop with three small exercises.

### 13.1 Exercise 1: browse a project README

1. Open the folder containing the project.
2. Use the Outline on the left to jump between the "Installation" and "Configuration" sections.
3. Press `Ctrl+F`, search for `API`, and use `F3` to move between hits.
4. Select a key passage, right-click "Add bookmark", leave a note, then click it in the Bookmarks panel to jump back.
5. Open Settings and switch between the dark and light themes; watch the reading area change.

### 13.2 Exercise 2: tidy meeting notes

1. Open a meeting-notes document, press `Ctrl+E` to enter Edit mode, and click the eye icon to open the live split preview.
2. Insert a task list from the right-click menu, fill in the action items, and watch the preview update on the right.
3. Use the undo / redo dropdowns to step back and forward a few times, then press `Shift+Alt+F` to format headings, lists and quotes in one shot.
4. Switch back to Reading, check the completed items, and press `Ctrl+S` to save.

### 13.3 Exercise 3: build a shareable API sheet

1. Insert a table, a code block and a callout from the right-click menu.
2. Center a table column with `:---:` and break a cell with `<br>`.
3. Mark critical parameters with a `> [!IMPORTANT]` callout.
4. Export HTML and PDF from the File menu and check that images, bookmarks and table formatting came through intact.

---

Get the "reading" basics flowing first, then build up editing, tidying and exporting as you go. Folio is not trying to replace every professional writing tool — its goal is to keep the whole local-Markdown loop of "read → change → keep reading" natural and uninterrupted.
