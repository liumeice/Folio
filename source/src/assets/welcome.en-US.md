# Welcome to Folio

**A local Markdown reader for Windows** · `1.1.0`

*Strictly follows the official GitHub GFM rendering standard; across many formatting scenarios it reproduces the intended result more faithfully than mainstream commercial Markdown software.*

> **Open and read — never get lost in long documents.**  
> Open a folder and its Markdown files become a complete book. Reading progress is saved automatically, important passages can be bookmarked, you can edit at any time, and one click exports for sharing — and when you need another language, you can translate the current document or the whole library right inside the app.

| Open and read | No getting lost | Read, edit & translate |
| :---: | :---: | :---: |
| A folder is a library | Outline, search and progress memory | `Ctrl+E` to edit · one-click translate |

<a id="toc"></a>

## Contents

- [Why it is worth using](#why-folio)
- [30-second quick start](#quick-start)
- [Features to try first](#try-first)
- [More help](#more-help)

<a id="why-folio"></a>

## Why it is worth using

### A more complete reading experience

- **Standards-based rendering, no format drift**: every scenario was adapted against the official [GitHub Flavored Markdown Spec](https://github.github.com/gfm/). Given the same sample document, Folio's output stays closer to the official standard on details such as soft line breaks, headings spanning lines, link reference definitions split across lines, and non-standard email autolinks; mainstream commercial software still shows several visible deviations.
- **A folder is a library, the reading experience is complete**: directory tree, document outline, section jumps, reading-progress memory, multiple tabs, and back/forward navigation — the full reading toolkit, so long documents never get lost; on launch the whole tab set from last time is restored.
- **Full-text search, precise targeting**: searches the whole library; even one- or two-character Chinese keywords match normally; clicking a result jumps straight to the paragraph.
- **Reading bookmarks, annotated in place**: select text, right-click to add a bookmark and write a note; bookmarks live in a `.mk` file next to the document — copy or move that file together with the document.
- **Local-first, privacy under your control**: reading, search and editing all happen on this machine — no sign-in, no telemetry. Only when you actively use cloud translation are the translatable text fragments sent to the translation endpoint you chose; code, links and file paths stay local.

### Writing and organizing are easier

- **Read and edit in one place, switching is smooth**: press `Ctrl+E` to enter editing instantly; task list items can be checked directly; `Ctrl+S` saves — no back-and-forth between Reading and Edit modes.
- **Live split preview**: the eye button in the editor bar opens a side-by-side preview that updates as you type, with formulas, Mermaid diagrams and two-way scroll sync.
- **No syntax to memorize, zero barrier to entry**: the right-click menu inserts tables, code blocks, callouts and emoji quickly; 105 common emoji are built in — pick and insert, no Markdown syntax required.
- **One-click tidying, standardized formatting**: press `Shift+Alt+F` to auto-format Markdown source, press `F2` to rename a file or folder quickly — batch organization gets easier.
- **External changes handled calmly**: when a file changes in Explorer or another program, Folio shows a banner and lets you reload or keep your edits.
- **Export and use as-is, formatting fully preserved**: one-click export to HTML and PDF; images, tables, footnotes and heading bookmarks all come along, and the exported file is ready to share.
- **One-click translation, source untouched**: translate the current document or recurse through the whole "Open Folder" library; each translation is saved as `original.language.md`. Works with external LLMs, DeepL / Google / Microsoft / Baidu / Youdao and local Ollama models, with glossaries, concurrency and retries.
- **Automatic updates and diagnosable problems**: built-in auto-update since 1.0.0; About can check for updates and open the log folder when you need to report an issue.

[↑ Back to contents](#toc)

<a id="quick-start"></a>

## 30-second quick start

1. **Open a file**: press `Ctrl+O` to open a single Markdown file, drag the file straight into the window, or double-click a `.md` after installation.
2. **Open a library**: choose File → Open Folder… to browse an entire directory as one book; folders can also be dragged into the window.
3. **Locate content fast**: click the Outline on the left to jump between sections; press `Ctrl+F` to search; press `Alt+↑` / `Alt+↓` to move to the previous / next section.
4. **Edit and save**: press `Ctrl+E` to enter Edit mode, then `Ctrl+S` to save when done.
5. **Translate**: configure an endpoint under Settings → Translation, then click Translate in the toolbar or choose Document → Translate as…; the translation is saved alongside and the source stays untouched.
6. **Export and share**: export HTML or PDF from the File menu, ready to distribute.

> [!TIP]
> The three most-used actions: `Ctrl+F` to search, `Ctrl+E` to edit, `Ctrl+S` to save. Once these three feel natural, most reading and editing tasks are covered.

[↑ Back to contents](#toc)

<a id="try-first"></a>

## Features to try first

| Try this | Watch for |
| :--- | :--- |
| Open a project's docs folder | Jump between the Installation / Configuration / Usage sections via the Outline |
| Search a Chinese keyword | Clicking a result lands exactly on the matching paragraph |
| Select text and right-click "Add bookmark" | The bookmark appears in the left panel and follows the document when renamed |
| Open several documents, quit and relaunch | Check that the whole tab set and each reading position are restored |
| Check a task list item | After saving, confirm `[ ]` became `[x]` in the source |
| Format a messy Markdown file | Press `Shift+Alt+F` to see the result, then `Ctrl+Z` to undo and compare |
| Click the eye icon in the editor bar | The preview updates beside the source and both scroll together |
| Export a PDF | Check that heading bookmarks, tables and images survive intact |
| Translate a Markdown file | Check that code, links and table structure survive, and the translation is saved as a new file |

[↑ Back to contents](#toc)

<a id="more-help"></a>

## More help

Read the [full guide](guide.md): UI entry points, search tips, editing, right-click insertion, reading bookmarks, source formatting, export settings, Markdown translation, automatic updates, the shortcut overview and FAQs.

> [!NOTE]
> The guide is both an in-app built-in document and the repository's official documentation — it supports reading, editing and full-text search like any other document. For update checks, the log folder or reporting an issue, open Help → About.
