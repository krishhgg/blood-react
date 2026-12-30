# Native bridge

**Status: built for one window on a Mac.** This page says how a commit of React becomes a frame in a window, and how the host's events come back. It builds on the [scheduler boundary](scheduler-boundary.md), which decides *what* may be shown. [`pkg/view`](../../pkg/view/src/view.blood) has the styles, layout, scene and input of a root, and [`pkg/page`](../../pkg/page/src/page.blood) joins it with JavaScript. [Steps](#steps) says what is not built, and [Limits](#limits) what works differently from a browser.

## The idea

- JavaScript has its thread. **Everything else is on the host's main thread:** styles, layout, drawing, hit testing, input and the windows.
- The host **takes the tree out of the lane**, works on it without the lock, and gives it back before the lane's next entry.
- For each root the host keeps a **view**: styles, layout, the display list, scroll offsets, hover, focus and capture. JavaScript never sees it. It belongs to one structural epoch.
- A frame is made when JavaScript has authorized it, or when only the host's own state changed. Otherwise nothing runs.

```text
JavaScript thread          lane (locked)          host's main thread
React, bridge ── commit ──▶ slots ──── step ────▶ apply to the tree
              ── measure ─▶ entry ──── step ────▶ styles, layout, answer
              ── present ─▶ entry ──── step ────▶ styles, layout, list, renderer
bridge, React ◀── events ── pool  ◀── dispatch ── hit test on the last list ◀── window
```

## 1. Who reads the tree while JavaScript goes on

**Decision: the host borrows it.** `Runtime.with_tree(mount, work)` takes the lock, swaps the tree for an empty one, and lets the lock go. `work` reads the tree. Then it takes the lock again and gives the tree back. Neither swap allocates or copies a node.

This is safe because JavaScript never touches a tree. Its calls put entries into the lane, and only the host handles them, on the same thread that borrows. So there is no commit, resync or resize during a loan. They wait:

| Meanwhile | What happens |
| --- | --- |
| A commit arrives | Its chunks wait in the lane's 8 slots. JavaScript goes on, and only waits if it fills all of them |
| JavaScript asks for a rebuild or closes the root | An entry like any other, handled after the loan |
| The root closes at once | Only a counter without a next value does this in a call of JavaScript. `return_tree` then hands the tree back, and it is freed without the lock |
| The window has another size | The event is on the host's thread, so it comes before or after |
| The host calls the lane itself | `step`, `dispatch` and `record_local_edit` fail an assertion. `with_tree` ends the loan with its closure, so this needs a mistake inside of `work` |

**Compared.** Every layout starts from nothing 120 times per second, as while a window is resized. JavaScript is busy and calls the lane at random moments. "Locked" does all of it under the lock. Times are min / p50 / p99 / max in microseconds.

| Nodes | Tree is | A call of JavaScript, n = 3,000 | Lock held for a frame | The frame | Frames |
| ---: | --- | --- | --- | --- | ---: |
| 10,000 | locked | 0.4 / 0.5 / 134 / 220 | 151 / 212 / 257 / 272 | 151 / 212 / 257 / 274 | 364 |
| 10,000 | copied | 0.4 / 0.5 / 58.4 / 144 | 99.8 / 146 / 161 / 167 | 226 / 276 / 297 / 299 | 365 |
| 10,000 | lent | 0.4 / 0.5 / 0.6 / 5.0 | 0.3 / 0.6 / 1.7 / 1.8 | 193 / 219 / 247 / 252 | 358 |
| 100,000 | locked | 0.4 / 0.5 / 2,385 / 5,434 | 2,314 / 2,393 / 3,656 / 5,530 | 2,314 / 2,393 / 3,656 / 5,530 | 456 |
| 100,000 | copied | 0.4 / 0.5 / 1,172 / 2,587 | 1,182 / 1,240 / 1,571 / 4,586 | 2,533 / 2,606 / 2,989 / 5,997 | 382 |
| 100,000 | lent | 0.4 / 0.5 / 0.6 / 2.9 | 0.7 / 1.2 / 2.5 / 2.9 | 2,251 / 2,296 / 2,439 / 2,476 | 363 |

One run with React 19 in a production build, on a shared arm64 Linux server with 16 cores and a load of 10 from other work. A copy of 10,000 nodes takes 480 KB and one of 100,000 takes 4.8 MB, without long texts. [`run-measure-frames.mjs`](../../packages/reconciler/adapters/quickjs/run-measure-frames.mjs) measures this and the frames below.

- **Lending** costs JavaScript nothing that can be measured. The lock is held for less than 3 µs at p99. It needs no memory for nodes. The list of changes takes one byte and at most 4 bytes for each node, for either way. Noting them takes about 2% of the time to apply 10,000 new nodes. Applying has become slower for [another reason](#the-time-to-apply).
- **Copying** needs 48 bytes for each node, and the memory of texts longer than 15 bytes a second time. This is only what the stand-in reads. Styles and properties would add to it. JavaScript waits while the host copies: up to 1.2 ms at p99 for 100,000 nodes. After small changes the copy is short, but a rebuild or a first frame copies everything. Layout itself is faster on the small nodes of a copy, but not by as much as the copy costs, except when few nodes changed. There the medians are within 3 µs.
- Copying is also easier to get wrong. A changed list of children changes the links of siblings that no operation named. Without them the races fail.
- A copy would pay if layout had a third thread and commits had to go on meanwhile. Nothing here needs that.

**A third way** is to move trees out of the lane for good, to the host's thread. Then applying a commit needs no lock either, which takes 5.2 ms for 10,000 new nodes today. It changes how the lane and the scheduler share a root. JavaScript only feels that time if it calls during it, so this stays [open](#open). Lending does not stand in its way.

**Rejected:** layout under the lock (see the table), a lock for each tree (the same wait, and two locks to order), and nodes that are copied when they are written (every reader pays for it, and there is only one).

### The time to apply

Applying 10,000 new nodes takes 24% longer in the check program than before this work. Both programs ran in turn, 6 rounds each with 20 commits, at a load of 11 to 13. The medians of the rounds were 4.23 ms (4.13 to 4.26) before and 5.24 ms (5.10 to 5.27) now.

- **The new code is a small part.** The new `pkg/core` in the old check program costs about 3%. Leaving out the notes saves about 2%.
- **The rest comes from the compiler.** The check program has grown, and Clang no longer inlines the parts of `apply_op`: it shrinks from 20.9 KB to 2.9 KB. An app of that size would lose the same.
- **`--lto=full` inlines them again,** and leaves 3.5%: 4.17 ms (4.09 to 4.24) now and 4.03 ms (3.99 to 4.07) before, both built with it. Without it, the same run had 5.21 ms (5.16 to 5.26) and 4.21 ms (4.15 to 4.23). All four programs ran in turn, 11 rounds each with 20 commits, at a load of 6 to 7. Release builds should use it, as the build of `run-first-frame.mjs` already does.

### What changed

The tree notes each position that a commit or a typed text changed, once, from the undo journal of the commit. A commit that is rolled back notes nothing. The host reads the list during the loan and clears it.

| Note | Layout (`p2/flexbox`) | Styles (`p2/style-tables`) |
| --- | --- | --- |
| `CHANGED_NODE`, a new node, or `CHANGED_PLACE`, one that was moved | `forget(at)` | a new block, inheritance, `first` and `last` |
| `CHANGED_CHILDREN`, noted at the old and at the new parent | `mark_content(at)` | rules for children |
| `CHANGED_CONTENT` | `mark_content(at)` if the text is another one | a new block if the list, `style` or attributes are others |

**Do the lists fit?** Yes. Styles run first. They read the tree's list and write the two lists of the style page. Those become `mark_style` and `mark_content`. Three things need care:

- **A new color is in neither list of the style page.** The display list is made again whole, so drawing only needs one bit: something changed. The style layer must set it.
- **`CHANGED_PLACE` is too broad for layout.** A node that moved below the same parent keeps its answers. Forgetting them is right, but slower. The step that joins layout decides by the parent that layout knows.
- **Lists are cleared when they are handed on,** not when layout is done, because layout keeps its marks through `Pending`.

**Nodes that are gone.** The list names the old parent of a deleted node, but neither the node nor what was below it. A test in `tree_tests.blood` says so. It need not name them, because the tree already says it: their positions have no parent, child or text, and `Tree.position` no longer finds their IDs. Some of them can be in the list for an earlier change. The view frees what it kept in four ways:

| Kept | Freed |
| --- | --- |
| Hover path, focus, capture, scroll offsets, running animations | They are few and kept by ID. After each loan the view drops those that `Tree.position` doesn't find. An animation left behind would keep the clock running |
| Numbers of blocks and inherited sets | By the sweep of the style page, which counts no users. For a position without a live node it must set the numbers to 0 and not mark them. `pkg/core` gets `is_live_at(at)` for this with the step for styles. A node that is only detached is live and keeps its numbers |
| Layout's cells and the `users` in them | They stay until the position is used again, 100 bytes each. The `users` say which answers of the *parent* rest on a cell, and the noted parent asks again. If the node itself was marked, layout finds no parent and drops the mark |
| Accessibility nodes | Below a noted parent, the last tree that was sent is compared with the new one |

**A position used again** is noted as `CHANGED_NODE`, whatever else is noted for it, and `forget` starts its cell anew. This can't happen in one commit: the tree refuses it with `ERR_REUSE_BEFORE_ACK`. It can happen in two commits between two loans. Old IDs have another generation, so hover or focus never moves to the new node.

**Rejected:** noting every deleted node. It costs 4 bytes and a write for each, and the view would still have to look after a rebuild.

## 2. The way of a frame

`Present` is authorized inside `step`. The host makes the frame **right then**, before the next step: stages 1 to 3 at once, 4 and 5 by the [clock](#4-the-frame-clock).

**Rejected: noting that a frame is due,** and making it at the next refresh or before the next entry that changes the tree. It would have to come before the next commit, because that can bring nodes that nobody has measured. But the bridge asks for a frame after *every* commit, so as many are made. JavaScript asked for 1,000 per second, 3 seconds long:

| Each frame takes the host longer by | Asked for | Made at once | Made when due | Refreshes with a frame |
| --- | ---: | ---: | ---: | ---: |
| 0 ms | 3,002 | 3,001 | 3,001 | 361 |
| 1 ms | 3,002 | 2,930 | 2,930 | 361 |
| 3 ms | 3,002 | 993 | 993 | 361 |

One run each with 1,000 nodes, at a load of 13. "Made when due" is counted from the same run: it leaves out each frame whose commit was drawn already.

Waiting can only leave out a frame of a commit that is drawn already, as after a new size. In the 400 races these were 18 of 29,285 authorized frames. If the kept list has the same commit, size and font, and nothing is noted, the host skips stages 1 to 3 for them without waiting. Waiting also needs more rules: the lane must stop before an entry, and a new font, a new size and typed text must make the due frame first.

**What keeps a slow host up** is the lane. It keeps two requests for a root and replaces the second, so the slower hosts in the table made fewer frames. The first request keeps its place, so frames still come. **Rejected:** leaving out a frame because a newer request is behind it. That request can be refused, for example when this frame lets in a held size. In a drag no frame might ever come.

| Stage | Reads | Kept for the next frame |
| --- | --- | --- |
| 1. Styles | tree, table, hover and other states | blocks, and the number of each node |
| 2. Layout | tree, layout styles, fonts | answers and boxes |
| 3. Display list | tree, boxes, styles | the list, until the next one |
| 4. Lowering | list, scroll offsets, scale | glyph atlas, images |
| 5. Renderer | tables of one frame | GPU buffers, a ring of frames |

1 to 3 need the loan. 4 and 5 do not.

**Display list.** It has the visible boxes in paint order: node ID, rectangle, colors, borders, text, clip and group. Subtrees outside of the window are skipped. It is made from nothing each time, because that costs little for what fits in a window, and a list that is patched can be wrong. A **group** is a part that moves as one: a scroller, a transform, an opacity. Boxes are relative to their group. So scrolling and those animations change one value and only repeat stages 4 and 5, without the tree. For this the list has a margin around each scroller. When the offset gets near its end, 3 runs again.

**Lowering** turns this into device pixels, rounded clips, glyphs in the atlas and batches in paint order. All renderers share it.

What each change causes:

| Change | Work | Cost known today |
| --- | --- | --- |
| One text, same height | its block, its lines, list | 1.0 µs of layout at 10,000 nodes |
| One text, other height | the answers above it, and one pass over a list whose rows move | 280 µs of layout |
| Hover that changes a color | the ancestors that differ, list | below 1 µs of styles |
| One scrolled pixel | stages 4 and 5 | 0.055 ms on the CPU for 5,000 rectangles with Vulkan |
| New width | layout from the root | 3.6 ms at 10,000 nodes |

The costs come from the pages of those branches, which use simple text. They were not measured together.

**The budget** is 8.33 ms for all. The threads overlap, but input that JavaScript handles goes through both. React decides whether that works, and not the host (min / p50 / p99 / max in microseconds, with the stand-in):

| Nodes | Changed | n | React and the bridge | Applying | Frame, tree lent | Frame, tree copied |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1,000 | 1 | 1,000 | 437 / 451 / 527 / 882 | 0.3 / 0.5 / 6.1 / 9.8 | 1.3 / 1.4 / 5.3 / 24.1 | 1.0 / 1.1 / 5.0 / 15.5 |
| 1,000 | 100 | 1,000 | 2,253 / 4,425 / 6,458 / 6,642 | 7.7 / 8.8 / 29.6 / 47.8 | 2.7 / 3.2 / 8.7 / 11.2 | 4.4 / 5.3 / 20.0 / 39.9 |
| 1,000 | 1,000 | 200 | 20,265 / 42,019 / 45,880 / 45,914 | 89.0 / 126 / 191 / 204 | 15.8 / 21.0 / 33.4 / 36.7 | 45.6 / 63.4 / 105 / 120 |
| 10,000 | 1 | 1,000 | 4,396 / 4,551 / 5,223 / 7,280 | 0.4 / 0.8 / 7.9 / 13.6 | 1.4 / 1.6 / 7.3 / 12.8 | 1.0 / 1.2 / 7.9 / 17.9 |
| 10,000 | 100 | 1,000 | 6,439 / 8,607 / 9,003 / 9,142 | 9.5 / 12.6 / 39.3 / 47.8 | 10.0 / 12.7 / 21.5 / 30.1 | 8.4 / 10.3 / 30.7 / 37.8 |
| 10,000 | 1,000 | 200 | 25,001 / 47,015 / 51,354 / 74,261 | 105 / 151 / 208 / 223 | 29.0 / 37.9 / 51.0 / 54.0 | 54.8 / 81.4 / 108 / 117 |

- With 100 changed nodes in a small tree, a frame fits. With 1,000 changed nodes React alone needs the time of five or six frames, and no host can repair that. Changes of that size have to be hover, scrolling or animations that the host does itself, or be fewer nodes with virtual scrolling.
- With 10,000 nodes that are mounted, even one changed node costs React more than half of the frame.
- The stand-in leaves out styles, fonts, flex, clips, paint and the GPU. So the numbers of the host say one thing: handing over the tree, the change list and the visible part take less than 0.1 ms even with 1,000 changed nodes. They grow much less than the tree.

## 3. Synchronous measuring

A measure is an entry of the lane. When it is its turn, every commit before it is applied. So the answer always comes from the **newest applied commit, the current size and the current font**. `measure_node` marks what changed, runs layout and adds up the way to the root. The next frame uses the same boxes. If nothing changed, only the adding is left.

- **Rejected: the layout of the last frame.** It would be older than the refs that JavaScript asks about.
- **Pending text.** In a native host text never is: the host shapes it when layout asks. In a browser, the text questions go back to JavaScript inside the same call, and it calls again with the answers, at most 6 rounds. The last round uses an estimate and leaves the text dirty (spec §8). No measure ends as pending.
- **Waiting.** A measure waits for a frame that is being made. To keep this short, the host handles all entries of the lane before it lowers and draws. A frame's stages 1 to 3 cannot be interrupted.
- **A frame can be authorized for an older size.** The step that authorizes it may let in a size that was held back. The components have not measured it. So `.Authorized` now carries the size of its frame, and layout uses that one. A held font is safe already: `Runtime.step` reports it before the next entry, and the host switches only then.

## 4. The frame clock

One pure function decides, from the state and the time: `decide` in [`clock.blood`](../../pkg/page/src/clock.blood). It is tested without a window. "In this refresh" means less than 8 ms after the last frame, unless the display has begun a new one since.

| Cause | When the frame goes out |
| --- | --- |
| `Present` authorized | At once if no frame went out in this refresh, else at the next tick. A newer one replaces the older |
| Hover, scrolling, caret, typed text | The same, if the host may draw without JavaScript |
| Animation | Each tick, until it ends |
| Another size of the window | In the resize callback, see below |
| Window hidden or minimized | Never, once the window says so with `Page.set_hidden`. JavaScript still gets its answers and authorizations. Callbacks of `requestAnimationFrame` wait |

**Drawing again without JavaScript** needs a [new rule](#proposals), which is `can_redraw` in the proof. If it says no, the host can still move groups of the old list, so scrolling goes on while a commit waits for its frame.

**Idle.** The display link (`CADisplayLink`, frame callbacks, a waitable swapchain) runs only while an animation, a held frame or a `requestAnimationFrame` needs it. Otherwise the main thread waits in the system's event loop without a time limit. JavaScript's thread wakes it with `Config.wake`, a C function that the window gives: once after each `Runtime.rest`, when there is an entry, a log, a first callback of `requestAnimationFrame`, or room for an event that had none. [`pkg/page_check`](../../pkg/page_check/src/main.blood) runs an app in such a loop, and checks that nothing wakes it when nothing happens.

**Live resize** must never show an old frame stretched.

- **A root that never measured** is laid out and drawn at the new size inside the callback, without JavaScript, if the rule above allows it.
- **A root that measured** needs JavaScript, and the lane holds sizes until it is done. Until then the old frame stays unscaled at the top left, and the rest shows the background color. The callback does not wait for JavaScript, because nothing bounds that.
- **macOS:** `contentsGravity` top left, `presentsWithTransaction` during the drag, and a timer in the modal loop that goes on with the lane. **Wayland:** acknowledge a size together with a buffer that has it. **X11:** the sync request protocol. **Windows:** `DXGI_SCALING_NONE`, and a timer in the modal loop.

The first two points are built. The third has not been tried yet.

## 5. Events

**Hit testing** goes over the *last list that was drawn*, from the top box down, because the user aims at what is on the screen. It applies the inverse of each group's transform, the scroll offset and the rounded clips. `pointer-events: none` skips a box, not its children. The order of the list is the z order, so there is no second one.

The list also has the structural epoch of its frame. The target is a node ID with its generation.

| The tree meanwhile | What happens |
| --- | --- |
| Same node, moved or changed | It gets the event, as in a browser |
| Node gone, or its slot used again | The lane refuses the event. The host drops it and tries no other node, because the user did not aim at that |
| Rebuilt after a rejection | The same: the epoch is an old one |

**The host's own part.** It dispatches first and changes its own state after, because a full pool refuses the whole event.

- **Hover** is computed from the path of the target, and again after each new frame, because content can move under a pointer that rests. Enter and leave go out for the difference.
- **Capture** sends moves to the node that has it. It ends on release, or when the node is gone.
- **Focus** is a node ID in the view. If the node is gone, focus is empty and the host sends blur to no one.
- **Typed text:** `dispatch` and `record_local_edit` in one `Runtime.call`, as now. The edit is in the change list, so the text is drawn without waiting for React.
- **Pointer moves:** the host sends the next one when JavaScript has read the last, and keeps only the newest. Down, up and keys are never merged, and a waiting move goes out before them.
- **Default actions** wait for JavaScript only if the target's `prevent_default_mask` asks for it. What the user does next waits behind such a key, in order.
- **A text field** has an `Editor` of [`pkg/text`](../../pkg/text/src/editor.blood) with the undo list and the composition. The text itself is in the tree. What React stores wins over what the field had, also in the middle of a composition, which then ends.
- **Tab** goes on from the focus, or from where the user pressed last. If that node is gone, it goes on from its place. The next scene scrolls to the new focus as Chromium does: to the middle if nothing of it showed, else no further than needed. Tab selects all of an `Input` and keeps the caret of a `TextArea`. Keys of a composition can't be prevented, and Tab doesn't move the focus then.
- A text over 4 MiB doesn't fit into a message, so an edit that makes one is refused.

## 6. Several windows, closing and memory

- One main thread for all windows, with one view per root. The turn takes one entry of the lane at a time, and looks at input after a fixed time, so a root with many commits can't block another window.
- **Order of closing does not matter.** A view has its mount as its key. When a root is no longer open, its view goes after the turn. An event or frame for it finds nothing. A new mount with the same root ID has another incarnation.
- A window closes its root, waits for nothing in JavaScript, and frees its GPU objects when the renderer has finished its last frame.
- **Memory.** Blood 0.0.23 ends the process if an allocation fails. A loan can't fail, because it allocates nothing. Views grow with the largest tree they had, and are freed with their root. A lost device is no failure: the renderer is made again, atlas and images are sent again, and the kept list is drawn.

## 7. The browser

The browser has one thread and no lock, so it needs no port and no loan: it calls the same functions with the tree of its lane. It shares styles, layout, the display list, hit testing, lowering and the clock's function, compiled to Wasm. It has its own source of ticks (`requestAnimationFrame`), its own text (questions to JavaScript, which may be pending), its own input, and a WebGPU renderer. If text is pending, the last frame stays.

## 8. What stays of `pkg/host`, and the renderer

The first demo is gone, with its frames in Blood's format, its bands, its fences and its accessibility batches. Accessibility comes back with the tree of `pkg/view`. What there is now:

| Part | |
| --- | --- |
| `window.blood` | opening, closing, size, waiting, frames, waking from another thread |
| `view.blood`, `view.m` | the input, the cursor and the clipboard |
| `renderer.blood`, `renderer.m` | drawing a frame of `pkg/paint` |
| `driver.blood` | does what a user would do, for tests |

**The input comes from a view of our own** (`BreactView` in [`view.m`](../../pkg/host/c/view.m)). It is transparent, lies over Blood's, and is the first responder. Blood hands the events of the mouse and the keyboard on to such a view and doesn't report them itself, and a test checks that. Blood's own events are not enough for a text field: they have no click counts, no commands of the key bindings, no replaced text, no `KeyDown` for a letter while a field has the focus, and they cut long texts. Blood keeps the menu, the size, closing and full screen. Modifiers are the exception: Blood keeps their events, so the view compares the flags of the last one.

- A key goes to the text system only when the app side asks for the event after it. Until then the view may have moved the focus.
- If Blood reports all of this itself one day, `Window.next` can read Blood's events instead, and `view.m` goes. Nothing else knows about the view. The tests stay as they are.

What the input lacks:

- A click doesn't wait until React has answered the one before. Two clicks in the same instant on a button that removes its row remove one row, and two in Chrome (measured), which lays out in between. The fix would hold the second click back until the commit of the first has come, with a time limit.
- The system can't read the text around the caret, which some input methods use for better choices.
- There is one rectangle for all of a composition, and the system can't ask which letter is at a point.
- The letter after a dead key has its own name as `key`, "e", and not "é". The text is "é".
- If the app is busy and a modifier goes down and up in that time, it can be missing. Keys and clicks still say which modifiers were down.
- The last step of a real wheel, from the system to the view under the pointer, is not tested: a made event has no place in a window. The tests send it through the same queue, and hand it to the view there.
- Not tried: a real Japanese or Chinese input method and its list, dictation, the emoji picker, and the menu with accents of a held key. The tests make the calls that these make.

**The program** is [`pkg/app`](../../pkg/app/src/app.blood): one window, one runtime and one page, in the loop of section 4. It does not do **live resize** as section 4 wants it. While the user drags an edge, the old frame stays unscaled at the top left, and the app gets its size when the drag ends.

- **The reason:** during the drag macOS runs a loop of its own and only calls a C function of ours. Such a function gets its state from a box of `std.hot`, and these boxes refuse linear types. `breact.js.Runtime` is linear.
- **The fix:** `pkg/js` gives a second, copyable handle for the calls of the page. Then the page and the painter go into such a box, and the callback, given to Blood's `poll_live`, does one `App.turn`.

**The renderer** has the interface that the Vulkan spike proposes. Metal, D3D12 and WebGPU can implement it:

```text
draw(frame) -> drawn, skipped, or an error
read() -> pixels
```

[`pkg/paint`](../../pkg/paint/src/frame.blood) turns a scene into a `frame`: tables of quads, sprites and clips, the pixels of the glyphs, and steps that say what to draw in paint order. A renderer knows no node, style or tree. It copies what it gets, so the caller keeps nothing. If no image is free, it answers `skipped`, and the clock tries again at the next tick. Each edge goes to the nearest device pixel, a border is whole pixels wide but at least one, and a glyph starts at a quarter of a pixel.

**The first frame** compiles the shaders. On an M-series MacBook it took 4.4 to 5.1 ms and once 39.5 ms (5 fresh processes), and 112 to 151 ms (5 more) with shaders that macOS had not seen before, as at the first start of all. Each later frame of the same scene, one button, took 0.3 to 0.4 ms. The program draws the first frame before it shows its window.

**On the Mac we draw ourselves,** in [`renderer.m`](../../pkg/host/c/renderer.m). Blood 0.0.23 still opens the window and presents its frames. Its own shapes and text cannot show a scene:

- Colors mix in linear light. Half black on white is 188 in Blood and 128 in CSS (measured; 127 with us, as 0x80 is a little more than half).
- A shape has one rounded clip. Clips within clips need several.
- There are no layers, so a group cannot fade as a whole.
- A border has the same width on all sides.
- Text is shaped by Blood. It takes no glyphs with positions.

**We rely on `blood_mac_set_post_pass`,** a C function of Blood's `ui` package that is in its header but not in its Blood interface. Blood calls our pass at the end of each frame, with the command buffer and the target, and we draw into a view of the target without the sRGB conversion. Taking a picture of a window calls the pass again, so it must be able to repeat the last frame. A test in [`pkg/render_check`](../../pkg/render_check/src/render_check_tests.blood) fails if the call does not come once for each frame, or if the size or format of the target is another one. If a new version of Blood drops the function, we stay with the old version until we have a `CAMetalLayer` of our own over Blood's window: `blood_mac_nswindow` gives the window, and only taking the target and presenting would be new. The passes stay as they are.

**At most 8 groups that fade as a whole can be nested,** as each needs a layer of its own. In a deeper one each item fades by itself, so items that overlap show through each other.

**What the GPU reads never changes.** Each frame has a new buffer. A new glyph is copied into its atlas by the GPU, in order with the frames, to a place that no glyph had before. A full atlas is replaced by a new one, and frames in flight keep the old one. So nothing has to be counted or waited for.

All indexes and sizes are checked in Blood before the C side sees them. If a buffer or texture is refused, or the GPU fails, showing the frame gives an error, and the next frame sends all glyphs again.

**The check** draws random scenes with nested groups, clips, layers, borders and glyphs, and compares each pixel with a second painter that works on the CPU straight from the scene. In 6,000 pictures at scale 1 and 2, pixels without a curved edge were off by less than 3 of 255, which is the rounding of the blends. At curved edges it was at most 10.4, and less than 3 in all but 1 % of the pictures.

## The proof

`run-races.mjs` runs React in QuickJS on its thread and the host on another, with random commits, failures, sizes, fonts, keys, typing, measures and closing. The host draws each authorized frame, and draws again when `can_redraw` allows it. It waits at random during a loan. A third of the runs use the real view, and a user who points, drags, scrolls, types and deletes. The others use a [stand-in for layout](../../pkg/js_check/src/rows.blood): rows as wide as the window, 8 px for each byte of text. Half of these lend the tree and half copy it. Checked are:

- each scene of the real view, against one that a new view makes of the same tree,
- each list of the stand-in, against one made from nothing by [other code](../../pkg/js_check/src/list.blood) that walks the tree by ID,
- the width in a frame of a root that measured, against the width that the app has rendered,
- the answers to measures, against the width of the app,
- the last frame of each root, against what React rendered,
- at the end, that nothing that the user did still waits.

1,200 runs passed, half with each version of React: 116,929 commits, 87,344 authorized frames, 135,771 frames drawn again, 12,803 measures, 4,545 rebuilds, and 43,892 times that the user of the real view did something. In 9,284 of the frames JavaScript used the lane while the host drew. 148 of the runs ended in the middle, as they should. 120 runs with the address sanitizer gave no report.

The races with the real view found two crashes that no unit test had: Tab before the first commit, and dragging after a double click when typing had made the text shorter.

To see whether the checks of the stand-in work, we broke the code in six ways, with 40 runs each. Five were found: the newest size instead of the authorized one, drawing again although components must measure, an old parent that is not noted, a copy without the links of siblings, and a typed text that is not noted. **One was not:** keeping layout's answers over a rebuild. The stand-in repairs itself there, because each node of a rebuilt tree is noted as new. A unit test of `pkg/view` catches it: after a rebuild, the view must have no answer, mark or scroll offset from the old tree.

### A whole page

`run-page-races.mjs` goes further: a random React app and a random user share one page, with its layout, texts, fields and clock. The app adds, moves, removes and changes nodes, styles, texts and fields. It measures, suspends, throws, uses timers and animation frames, and loses some of its commits. The user points, drags, scrolls, types, composes, copies and pastes. The window changes its size and scale, or closes in the middle. Checked are:

- after each turn, the boxes, glyphs, scene, fields, hovered nodes and focus, against those that the same tree gives without a past,
- what is typed into a field that the app leaves alone, letter by letter, and what is selected there, against a small model,
- that the input method hears of each composition that the page ends,
- when both sides are done, that the tree is the one of React, that each measure is where the scene has the box, and that nothing wakes or draws any more,
- after closing, that the lane holds nothing.

3,000 runs passed in a row: 2,695,253 comparisons, 848,918 frames, 1,098,055 inputs. 250 runs with the address sanitizer and 250 with the thread sanitizer gave no report.

We broke the code in 16 ways, with 300 runs each, and 15 were found. In the rarest two, only 2 and 4 of the 300 runs failed. **One was not:** keeping hovered nodes that are gone. The lane refuses an event to a node that is not there, so nothing needed the line that forgot them, and it is gone.

The app uses the React renderer of the tests, and not `packages/core`. The letters are those of a simple font. After a lost commit, the focus and scroll offsets are gone.

## Steps

| | Step | Check |
| --- | --- | --- |
| 1 | Lend the tree, note changes, size of a frame | tests of the tree and lane (done) |
| 2 | Races and measurements with a stand-in | `run-races.mjs`, also with sanitizers (done) |
| 3 | `pkg/view`: the layout engine over a lent tree | races with the real engine, against a layout from nothing (done) |
| 4 | Real display list with clips and groups, and hit testing | random pages against Chromium (done) |
| 5 | Lowering to tables and batches | pixels against a reference drawn on the CPU (done) |
| 6 | Frame clock, waking the event loop, waiting `requestAnimationFrame` | a table of cases with a fake clock, and no CPU time when idle (done) |
| 7 | Renderer interface over `present_frame`, first real window | screenshot of a React app |
| 8 | Measuring with the real layout | races, and an app in `pkg/page_check` (done) |
| 9 | Pointer, keys, focus and capture | recorded inputs, with commits between frame and event (done) |
| 10 | Typed text and IME | typing while React is slow (done) |
| 11 | Scrolling by groups | no layout and no JavaScript in a trace of it |
| 12 | Live resize, one pull request per system | a recorded drag without a stretched frame |
| 13 | Several windows, closing in any order | races with windows |
| 14 | Browser host | the same scenes, compared as pixels |

## Limits

What the view does differently from a browser, or not at all.

**Drawing**

- A box in a group with opacity is cut off by a scroller between it and its containing block, although the block is outside of the scroller.
- Corners are circles, and a radius in percent takes the shorter side. If only one axis clips, it clips without round corners.
- `sticky` boxes move along with a scroll until the next scene, which puts them right.
- Backgrounds of spans inside of a text are not drawn.
- The wire format has no `order` for flex items.

**Scrolling**

- Scroll bars show where one is, but can't be dragged.
- Where Tab scrolls to, the shift of `sticky` boxes does not count.
- Dragging past the edge of a field scrolls only while the pointer moves.
- A box that is entirely left of the page still counts for how far one can scroll down.

**Input**

- Only text in fields can be selected and copied.
- JavaScript gets the text of a composition as edits. It gets no events for its start and end.
- If JavaScript never answers a key that it could prevent, all later input of the window waits.
- While such a key waits, or JavaScript has no room for events, `text_target` still says where the caret was before.

## Proposals

These touch pages that this one does not own. Nothing in the wire format changes.

1. **Styles, accepted:** a bit for a change that only draws again.
2. **Scheduler, open:** the rule for drawing again, as it would stand in §9.2 of the [spec](wire-v1-spec.md):

> **`Redraw`** (host call, no frame). The host may draw a root again without a request, for example for hover, scrolling, an animation, typed text or a new size. It needs `alive == true`, `requires_resync == false`, `settle_required == false`, `structural_epoch == latest_presented_structural_epoch`, and `latest_applied_commit == latest_presented_commit`. It draws the current tree with the current viewport and font. It changes no state of the root and sends nothing. If it is not allowed, the host may only move, fade or transform parts of the last frame as a whole, without reading the tree.
>
> - **Typed text.** A local edit is no commit, so it does not prevent a redraw, and the frame shows it. While an applied commit waits for its presentation, the text waits too.
> - **A root that must measure.** `settle_required` prevents it until a presentation clears it. After that a root with `measured` may be drawn again. If hover then moves a measured node, no component runs, as in a browser.
> - **Sizes.** The epochs of the sizes are not compared. A root that never measured is drawn at a new size at once, also before JavaScript has read it. A held size is not the viewport yet, so it does not show.
> - **Fonts.** A font that waits is not used. When it changes, each root gets a new `resize_epoch`, so one that has measured must settle first.
> - **A rejected commit.** The tree is as before, but a redraw is refused until the first frame of the rebuilt epoch. Style numbers may already mean something else. Chunks of an unfinished commit are not in the tree and prevent nothing.
> - **A new root** has no presented commit, so its first frame needs a request.

The model would get `mayRedraw()`, and Blood the same function in `pkg/core`. These would check it:

- **Both exhaustive searches** (one root, and two roots with sizes and fonts) and `compare-scheduler` ask it after each step. Whenever it says yes, the tree without local edits must hash as it did at the last authorized frame, and in a root that has measured every component must have run for the current epochs. Blood must give the same answer.
- **Traces** for the six cases above, and for a refused presentation, which must change nothing.
- **The races** already do it with frames. Without `settle_required` in the rule they fail.

## Open

- **Fast scrolling past the margin** while a commit is applied but not authorized yet: the tree has nodes that must not be shown, and the old list ends. The host would show the background. The other answer is to hold the commit back.
- **Applying commits without the lock,** the third way of section 1.
- **A full event pool.** Moves can wait. For a click or key, the host can keep a short queue or drop it. The queue needs a limit too.
- **One main thread.** If layout and list of a real app take longer than half a frame, a third thread is the next idea, and then copying is worth another look.
