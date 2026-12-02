# Course indexes: spec

Status: L6, L7 and L8 are built.

## Problem

Exam questions are retrieved through structure. Which classes relate and how, which problems reduce to which, which proof move fits which cue, which algorithm has which property. A course summary is ordered by lecture, so that structure exists only in the student's head. Plain Markdown lists of it were tried and rejected: they are hard to scan and cannot hide what has not been learned yet.

## Behaviour

- Each course gets an **Indexes** tab, behind the feature flag `indexes`. The tab holds any number of indexes. Each index has a **kind**, and the kind picks its view:

  | Kind | View | Example use |
  |---|---|---|
  | `tree` | Collapsible outline: unit → section → item (definition, theorem, example, technique) with content | Lecture-by-lecture storage index |
  | `relations` | Positioned nodes plus typed relations (proved / open / conditional), filterable by type | Complexity-class map; inclusion and separation results |
  | `graph` | Nodes plus directed edges, each edge labelled with the idea | Reduction graph with the gadget on each arrow |
  | `cards` | Cards with a title, a cue ("when to try it") and the move | Proof-technique catalogue; design-pattern catalogue in Idea–Algorithm–Correctness–Time form |
  | `matrix` | Rows × columns, each cell a short value and a note | Algorithm × property table (complete, optimal, time, space) |

- **Every entry carries a `unit` number**, the lecture it was introduced in. When the course's learned-through marker is set, entries with a later unit are hidden. A viewer-only "show up to lecture N" selector can narrow the view further, never widen it. It runs in the browser and lists only the lectures the server let through.
- **Recall mode** hides each entry's content until it is clicked, and is on by default. The hidden content is not in the DOM at all (it is rendered conditionally, never hidden with CSS), so it cannot be found with find-in-page, copied or read by a screen reader until opened. Titles, labels, item types and where links stay visible as the cues to recall from. A toggle turns recall mode off and "Hide all again" closes what was opened; the preference is stored per device. The rendered text does travel in the page payload: recall mode is self-testing, and the learned-through gate above is the access boundary. A later story adds "quiz me" mode, which hides one node and asks for it.
- Every entry can point to where it was taught: a session, and optionally a document page. The link opens that page. The server resolves it: a `fileId` that exists in this course opens the document (at `page`), otherwise the lecture or recitation with that number opens, and otherwise the label is plain text. Links are never built from index text and are not gated.
- **Routes:** `/c/<slug>/indexes` shows the first index by key (or an empty state) and `/c/<slug>/indexes/<key>` shows that one, with no redirect. An unknown or malformed key is a 404. The flag `indexes` is on for phone and desktop (tablet inherits desktop); with it off the tab is hidden and the page says it is unavailable.
- **The gate runs on the server.** The page loads the index, applies the learned-through marker, and renders Markdown only for the entries that remain, so entries past the marker are not in the DOM and not in the response payload either. Only the gated view model reaches client components, never database rows. A banner shows how many entries are hidden.
- **Until each kind has its own view,** every kind is shown as a plain outline of titles with a lecture badge and no bodies, so it is recall-safe. Kinds without a dedicated view keep this outline as their fallback.
- **Corrections in place:** an Edit toggle lets the student change an entry's fields or delete it. Drafts from AI are marked "draft" until the student accepts or edits them.

## Authoring

- **MCP `put_course_index {course, key, kind, title, data}`** creates or replaces the index with that key, whole (no merge). The data is validated against the kind's zod schema, and the call returns every validation problem on failure. A chat assistant drafts indexes this way from course material.
- **Replace guard:** put takes an optional `revision`. If it is given, it must equal the stored revision. If it is omitted, the index is replaced only while it is still a draft, so a put never overwrites the student's accepted or edited index by accident: read it with get, keep their changes, and pass the revision. An identical re-put changes nothing. The kind may change on replace.
- **MCP `get_course_index {course, key?}`** returns the current data and revision, including the student's corrections, so a redraft can preserve them. Without `key` it lists the course's indexes.
- **Gate at read:** the learned-through gate applies when an index is read for display, not when it is stored, so a whole course can be stored ahead of the marker.
- **Size caps:** the data for one index is at most 1 MB of JSON for every writer, plus count and length caps per kind. The MCP tool may impose a lower cap of its own, because of the transport.
- An in-app "Draft from material" action is out of scope for now. Drafting happens in chat, where the material is already open.

## Data (expand-only)

**`course_indexes`:**
- `id`, `project_id`
- `key`: unique per project; lowercase letters, digits and dashes, 1-64 characters, starting with a letter or digit
- `kind`: text check
- `title`
- `data` (jsonb)
- `draft`: boolean
- `revision`: integer, starts at 1 and goes up by one on every write; the put guard
- `actor_login`: who last wrote the row (null for MCP key callers and the system)
- `created_at`, `updated_at`

The data schemas are zod schemas in `packages/shared`, one per kind:
- `tree`: `units[{unit, title, sub?, sections[{title, items[{type, title, body, where?}]}]}]`. `type` is one of `definition`, `theorem`, `lemma`, `example`, `technique`, `algorithm`, `note`.
- `relations`: `nodes[{id, label, sub?, unit, x, y, w?, h?, body?, where?}]` and `relations[{id, type: proved|open|conditional, unit, nodes[], title, why, where?}]`
- `graph`: `nodes[{id, label, unit, x?, y?, body?, where?}]` and `edges[{from, to, unit, label, body?, where?}]`. `x` and `y` come together or not at all; without them the view lays the node out.
- `cards`: `cards[{unit, title, cue, body, where?, fields?: [{name, value}]}]`. `fields` is a list, not a record, because jsonb does not keep object key order and the order of Idea, Algorithm, Correctness and Time matters.
- `matrix`: `rows[{id, label, unit, where?}]`, `cols[{id, label}]`, `cells[{row, col, value, note?}]`

`where` is `{kind: lecture|recitation, number, fileId?, page?}`, on every entry type: where it was taught. `page` needs `fileId`. It is not checked for existence when written; a view shows an unresolvable link as plain text.

Every object rejects unknown fields. Ids are unique within their list, and every reference (relation nodes, edge ends, cell row and column) must resolve.

Text fields support Markdown and math, rendered with the existing renderer.

## Views

- These are client components under `components/indexes/`.
- `tree` and `cards` are plain HTML.
- `relations` and `graph` use SVG with the mind map's pan and zoom pattern. Node positions come from the data; when positions are missing, `graph` lays nodes out with d3-force, which is already a dependency.
- The `relations` map follows the mind map's structure: a transformed world holding an aria-hidden SVG for lines and absolutely positioned HTML nodes, so labels keep text wrapping, math and native focus.
  - A node's `x,y` is the top-left corner of its box. The default size is 140 by 40, or 52 high when the node has a `sub` line.
  - A one-node relation is a badge at the node's top-right corner. A two-node relation is a line between the centres; parallel relations on the same pair bow apart as curves. A relation with three or more nodes is spokes from the centroid, with the badge there.
  - The type is never colour alone: proved is a solid line, open is dashed, conditional is dotted, and the badge carries a check, a question mark or an arrow. The detail panel names the type in text.
  - Nodes form one tab stop (roving tabindex): arrow keys move to the nearest node in that direction, Enter selects, Escape clears, and `+`, `-` and `0` zoom and fit. Pan and zoom live in a reusable hook; a plain wheel scrolls the page and Ctrl or Cmd with the wheel zooms.
- The `graph` map reuses the relation map's pan and zoom hook and box helpers.
  - Layout runs on the server: nodes without a stored `x,y` are placed by a seeded d3-force simulation over the full graph, rounded to integers and cached per index revision. Laying out the full graph keeps nodes where they are as lectures unlock; only the positions of visible nodes are sent. The client therefore draws fixed positions, so server and client renders agree and no layout code ships to the browser.
  - Each edge is an arrow: a straight segment between the node centres, clipped 4 px short of both borders. Edges on the same pair of nodes bow apart as curves, so A to B and B to A separate, and a self-loop is a cubic at the node's top-right corner. The arrowhead is an SVG marker filled with `currentColor`. Edges have no types, so colour carries no meaning; selection is a thicker stroke plus `aria-pressed`.
  - With recall on, an edge's label chip shows "?" and is named "Show the idea for A → B"; the label and body stay out of the DOM and attributes until revealed, and one reveal covers both. Node labels are always visible; a node's body is revealed in the detail panel.
  - Keyboard: nodes are one tab stop, arrow keys move to the nearest node in that direction, Enter selects, Escape clears, and `+`, `-` and `0` zoom and fit. Chips are a pointer shortcut and are not tab stops; keyboard users reach edges through the node detail panel ("Reduced from" and "Used for" buttons) and the edge list under the map, which also holds every edge as "A → B" with the same reveal.
- `cards` is a responsive grid, one column on phones. Each card shows its title, unit and cue; with recall mode on, the move (the body, then the fields in their stored order) is absent from the DOM until "Show the move" is pressed. "Prompt with: Cue only" also hides the title behind a "Card N" heading until the move is shown. The prompt mode is not stored.
- Entry keys are stable under the learned-through gate, so a key always names the same entry whether or not later entries are hidden. Edges are keyed by endpoints, unit and a count within that group, cells by row and column, columns by id; ids may contain colons, so composite keys are JSON. The server renders Markdown for every entry once and sends only the Markdown of entries that survived the gate.
- `matrix` is an HTML table inside a sideways-scrolling region; the header row and the first column are sticky (the first column sticks to the inline start, so it mirrors in right-to-left text), and phones scroll the table rather than turning rows into cards. Row labels and column headers are always visible. With recall mode on, each cell's value and note share one reveal and are absent from the DOM and from every attribute until it is opened; a "Show row" button opens every closed cell in its row. A missing cell shows a dash with the screen-reader text "No value". The table is an ARIA grid with one tab stop: arrows move between cells, Home and End go to the ends of the row, Ctrl+Home and Ctrl+End to the corners, and Enter or Space reveals and selects a cell. The note of the selected cell appears in a detail panel below the table.
- The views work at phone width: they collapse to a single column, and the SVG views pan.

## Stories

- **L6:** the migration, the zod schemas and the MCP put/get tools, with golden tests.
- **L7 (built):** the Indexes tab and route, `tree` and `relations` views (the map plus a relation list with a type filter), the learned-through gate and recall mode. A kind without a view yet, such as the L8 kinds, falls back to a plain outline of its entries.
- **L8 (built):** the `graph`, `cards` and `matrix` views, and Edit in place with an accept-draft action.

## Corrections in place

- **Edit mode.** The header has an Edit toggle (`aria-pressed`, with the words "Edit: on" or "Edit: off"). It is off on every visit and never stored. The Edit buttons appear only while it is on, and only when the `indexes.edit` flag is on for the device. That flag defaults to on for phone and desktop: corrections are short, and the phone is where indexes are studied and mistakes are noticed. Setting it off turns editing off in the UI and refuses it on the server.
- **Accept draft.** A draft shows an Accept draft button that sends the revision the student is looking at. If a newer draft arrived from chat, the accept is refused as stale and the student reloads and reviews it first.
- **What can be edited.** Titles, labels, text, Markdown, units, "where it was taught" links, a card's ordered fields, and a matrix cell's value and note (an empty cell is created by giving it a value). Ids, positions and structure never change, and entries are not added here: adding happens in chat. A unit, relation node, graph node, matrix row or card can be deleted. Deleting a node or row also removes the visible relations, edges or cells that use it, and the confirmation says how many. A delete is refused while entries from later lectures still use the node, because hidden data is never dropped.
- **Patches, not replacements.** The editor sends one entry's change, not the index. The server applies it to the full data under a row lock, so entries the learned-through marker hides are carried over untouched. The editor sends the entry as it read it (`base`) so the server can tell whether it changed meanwhile.
- **Conflicts.** If the entry changed elsewhere, the editor shows the current version beside the student's text with "Keep mine" (save over it) and "Use current" (drop the edit). If a new draft arrived while editing, the form keeps its text, Reload fetches the new draft, and the next save is checked entry by entry. Editing a draft also accepts it. The assistant's put is then refused unless it passes the current revision, so it reads the student's corrections first.
- **Unit past the marker.** Saving is allowed, and the form warns first that the entry will stay hidden until that lecture is learned (and that a node's links will be hidden too).

## Tests

- **Unit:** schema validation per kind; the gating filter.
- **Component:** each view renders a synthetic index; recall mode hides and reveals content.
- **e2e:** put an index through the MCP route, open the tab, see later units hidden after setting the marker.

## Out of scope

Deriving indexes from the mind map or the notes graph; collaboration; export.
