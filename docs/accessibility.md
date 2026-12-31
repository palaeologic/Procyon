# Accessibility

Procyon aims for [WCAG 2.2](https://www.w3.org/TR/WCAG22/), level AA. We check that with tests, but **nobody who uses assistive technology has tried it yet**, and no one outside the project has audited it. Please [open an issue](https://github.com/palaeologic/Procyon/issues) if something gets in your way.

## The graph and the table

A drawing can't be read by a screen reader, so **Table** shows the same records and links as rows, with their kind and source, and the same "Why?" buttons. Everything the graph offers can be reached there or in the panels beside it. The one on the left also lists what is on the graph, by class. A path is told record by record. The map has a table beside it that holds the same places and records. A saved view remembers which of them you used.

The graph itself also works without a mouse. A line at its lower edge says what the current record or link is, and screen readers announce it.

| Key | On the graph |
|---|---|
| Arrow keys | Go to the next record in that direction |
| Shift and arrow keys | Go through the links of the current record |
| Enter or Space | Show the details, or the next records where there are more |
| M | Start or stop moving the current record with the arrow keys |
| Plus and minus, 0 | Zoom, show everything |
| Escape | Leave the current record, then close the details |
| / | Go to the search field, from anywhere in Explore |

**Moving around**, the keyboard button beside the graph, shows this list and has buttons that replace dragging.

**Definitions** has the same keys: from class to class, with Shift through the links of a class. Enter opens one, and Escape closes it again. The list beside the graph holds everything that is drawn, and more. There, the arrow keys go from line to line, and to the right and left they unfold and fold a class. The / key goes to its search field.

The map works the same way. Arrow keys go to the next mark, and with Shift they move the map. Enter opens a place, or comes closer where several places share a mark. It has the same button with the same help.

**Ask** leaves the focus in its field, with the words selected, so you can type the next question at once. The page announces how a question was understood and how many records there are.

**Query** has an ordinary text field. Its colours and line numbers only repeat what is in it, so a screen reader leaves them out. Tab leaves the field, as it does everywhere, and Ctrl+Enter runs the query. A mistake comes as a message, with a button that takes you to its place in your text.

## How it is made

- **Colour never stands alone.** A class has a colour, an icon and a shape. Calculated links are dashed, and the words "Original" or "Calculated" are always there. A bar only repeats the number beside it. A class that someone hides on the graph has a crossed-out eye and a button with another name.
- **Light and dark**, following your system until you choose.
- **Zoom and small screens.** Down to 320 pixels wide nothing is cut off or needs sideways scrolling, except the graph and wide tables, which may.
- **Less movement.** If your system asks for it, nothing is animated.
- **Time.** Five minutes before you are signed out, a message says so and offers to renew without losing your work.
- **Every state has words**: loading, nothing found, only a part shown, took too long, out of date, and what to do next. What narrows a search down is always in view, and an empty answer offers to widen it.

## How it is tested

| What | How |
|---|---|
| More than twenty screens, in light and dark | IBM's accessibility checker with its WCAG 2.2 rules, in Chrome |
| The way from a search to an explanation | A test that only uses the keyboard |
| Counting, the map, and the definitions | Tests that only use the keyboard |
| Moving a record, and moving the map | A test with keys, and one with buttons |
| 320 pixels wide, which equals 400% zoom | A test of every section, also with a wide font |
| Buttons and fields of at least 24 by 24 pixels | A test that measures them |

`bun run test:e2e` runs all of these, and so does every change on GitHub. Automated rules find perhaps half of all problems.

## Known gaps

- Not tried with a screen reader, voice control or a switch, nor in browsers other than Chrome.
- On a graph with thousands of links, or a map with thousands of places, going through them by key takes long. The tables are quicker.
- English only.
