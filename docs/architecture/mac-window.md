# The window on the Mac

[`pkg/host`](../../pkg/host/src/window.blood) opens a window, reports what the user does in it, and draws frames of [`pkg/paint`](scene-and-paint.md) with Metal. It knows no React, no tree and no layout. Linux and Windows have no window of ours yet: there, opening one gives an error.

| Part | |
| --- | --- |
| `window.blood` | opening, closing, size, waiting, frames, waking from another thread |
| `view.blood`, `view.m` | the input, the cursor and the clipboard |
| `renderer.blood`, `renderer.m` | drawing a frame of `pkg/paint` |
| `driver.blood` | does what a user would do, for tests |

**The input comes from a view of our own** (`BreactView` in [`view.m`](../../pkg/host/c/view.m)). It is transparent, lies over Blood's, and is the first responder. Blood hands the events of the mouse and the keyboard on to such a view and doesn't report them itself, and a test checks that. Blood's own events are not enough for a text field: they have no click counts, no commands of the key bindings, no replaced text, no `KeyDown` for a letter while a field has the focus, and they cut long texts. Blood keeps the menu, the size, closing and full screen. Modifiers are the exception, see below.

**Modifiers need an app class of our own.** Blood takes the event of a modifier from the queue of the app and doesn't hand it on, so no view gets it. Blood then reports only the flags, without the side, and after all other events of the queue. A monitor of AppKit doesn't help: it sees an event when the app hands it on, which Blood doesn't do here. So the `NSApplication` is of a small class of ours (`BreactApplication`). It shows the view each modifier as Blood takes it from the queue, in order with the keys and clicks, and changes nothing else.

- The first to ask for the `NSApplication` decides its class. `Window.open` does so before it calls Blood. Pictures don't make one.
- A modifier that is held while the window loses the focus, and released elsewhere, gives no `KeyUp`. `WindowFocus(false)` is the only sign, as in a browser: in Chromium 161 a page that loses the focus with Shift held gets `blur` and no `keyup`. Nothing stays pressed for us, as each key and click has its own modifiers.
- If a version of Blood, or anything else in the program, makes it first, the class is the usual one. Windows and all other input go on as before, but a modifier then only comes with the next key, and one that goes down and up alone is missing. The tests of the modifiers fail in that case.

About the rest of the input:

- A key goes to the text system only when the app side asks for the event after it. Until then the view may have moved the focus.
- A paste reads the clipboard at that time too, so it gets what a cut or a copy before it put there. macOS counts the writes to the clipboard. Before a copy, a cut and a paste the window compares the count, and sends `ClipboardChanged` if another program wrote. It never writes over something newer.
- If Blood reports all of this itself one day, `Window.next` can read Blood's events instead, and `view.m` goes. Nothing else knows about the view. The tests stay as they are.

**A click on a window in the background** only gives it the focus, as in other Mac apps, and the app doesn't hear of it. On a virtual Mac, 3 of 3 clicks without the focus were lost like this, and 3 of 3 with it arrived.

What the input lacks:

- The system can't read the text around the caret, which some input methods use for better choices.
- There is one rectangle for all of a composition, and the system can't ask which letter is at a point.
- The letter after a dead key has its own name as `key`, "e", and not "é". The text is "é".
- The last step of a real wheel, from the system to the view under the pointer, is not tested: a made event has no place in a window. The tests send it through the same queue, and hand it to the view there.
- Not tried: a real Japanese or Chinese input method and its list, dictation, the emoji picker, and the menu with accents of a held key. The tests make the calls that these make.

**Live resize is missing.** While the user drags an edge, the old frame stays unscaled at the top left, and the new size comes when the drag ends.

## The renderer

The renderer has a small interface. Metal, D3D12 and WebGPU can implement it:

```text
draw(frame) -> drawn, skipped, or an error
read() -> pixels
```

[`pkg/paint`](../../pkg/paint/src/frame.blood) turns a scene into a `frame`: tables of quads, sprites and clips, the pixels of the glyphs, and steps that say what to draw in paint order. A renderer knows no node, style or tree. It copies what it gets, so the caller keeps nothing. If no image is free, it answers `skipped`, and the caller tries again at the next tick. Each edge goes to the nearest device pixel, a border is whole pixels wide but at least one, and a glyph starts at a quarter of a pixel.

**The first frame** compiles the shaders. On an M-series MacBook it took 4.4 to 5.1 ms and once 39.5 ms (5 fresh processes), and 112 to 151 ms (5 more) with shaders that macOS had not seen before, as at the first start of all. Each later frame of the same scene, one button, took 0.3 to 0.4 ms. All windows share the shaders, and they stay until the program ends.

**A closed window leaves nothing of ours behind.** `drive_live` counts our views, our renderers and the windows of the system below them. Each goes off the count in its `dealloc`, not when we close it, so one that anything still keeps is noticed. On a virtual Mac this count is all that a test can go by: the heap and the memory of the GPU go up and down by MiB there. Other kinds of leaks only show on a real Mac.

There the heap grows also without a mistake of ours. macOS 26.2 keeps 1 to 2 KiB of each window with a title bar for good: observers that AppKit adds for the title bar. A program with nothing but AppKit shows the same, and nothing stays of windows without a title bar. The system also keeps small freed blocks for later, and that fills up over about 300 windows, but not when `MallocNanoZone=0` is set. So a limit for the growth alone fits one shell and fails in another. The test warms up with 300 apps, and then compares 100 apps with 100 empty windows of Blood. An app may leave 1 KiB more. It does so twice and takes the smaller growth of each, since now and then the heap grows by about 540 KiB once, also with nothing but empty windows. With the first app, the apps left between 52 KiB less and 42 KiB more in 20 runs, half of them with `MallocNanoZone=0`. With 2 KiB lost per app on purpose, it was 128 to 218 KiB more in 16 runs.

**On the Mac we draw ourselves,** in [`renderer.m`](../../pkg/host/c/renderer.m). Blood 0.0.23 still opens the window and presents its frames. Its own shapes and text cannot show a scene:

- Colors mix in linear light. Half black on white is 188 in Blood and 128 in CSS (measured; 127 with us, as 0x80 is a little more than half).
- A shape has one rounded clip. Clips within clips need several.
- There are no layers, so a group cannot fade as a whole.
- A border has the same width on all sides.
- Text is shaped by Blood. It takes no glyphs with positions.

**We rely on `blood_mac_set_post_pass`,** a C function of Blood's `ui` package that is in its header but not in its Blood interface. Blood calls our pass at the end of each frame, with the command buffer and the target, and we draw into a view of the target without the sRGB conversion. Taking a picture of a window calls the pass again, so it must be able to repeat the last frame. A test in [`pkg/render_check`](../../pkg/render_check/src/render_check_tests.blood) fails if the call does not come once for each frame, or if the size or format of the target is another one. If a new version of Blood drops the function, we stay with the old version until we have a `CAMetalLayer` of our own over Blood's window: `blood_mac_nswindow` gives the window, and only taking the target and presenting would be new. The passes stay as they are.

**At most 8 groups that fade as a whole can be nested,** as each needs a layer of its own. In a deeper one each item fades by itself, so items that overlap show through each other.

**What the GPU reads never changes.** Each frame has a new buffer. A new glyph is copied into its atlas by the GPU, in order with the frames, to a place that no glyph had before. A full atlas is replaced by a new one, and frames in flight keep the old one. So nothing has to be counted or waited for.

All indexes and sizes, those of the atlases too, are checked in Blood before the C side sees them. If a buffer or texture is refused, showing the frame gives an error. If the GPU fails, a later frame gives it, as the GPU works after us. Each error is said once. It drops all textures, and the next frame sends all glyphs again. A window whose frames come from another GPU than before gives such an error too, but that is not tested.

**The check** draws random scenes with nested groups, clips, layers, borders and glyphs, and compares each pixel with a second painter that works on the CPU straight from the scene. In 6,000 pictures at scale 1 and 2, pixels without a curved edge were off by less than 3 of 255, which is the rounding of the blends. At curved edges it was at most 10.4, and less than 3 in all but 1 % of the pictures.
