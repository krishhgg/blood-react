# The input method on the Mac

**Status: the events of the window reach the view's `Input`.** [`pkg/coretext_ime`](../../pkg/coretext_ime/src/input_method.blood) connects the input method of the system with the focused text field: Japanese or Chinese text that is not final yet, dead keys, emoji and dictation. No app uses it yet.

## How to use it

- Keep one `InputMethod` for each window. Call `place` with a `Caret` when a text field has the focus, and after each change of its caret, its selection or its place in the window. Call it with `.None` when no field has the focus. Only with a caret do keys go to the input method.
- The rectangle of the `Caret` is where the candidate window opens. For that, give the caret within the composed text.
- The `selection` of the `Caret` is in UTF-16 units. While there is a composition, both ends are where its text starts, because Blood counts the marked text from there.
- Give each event of the window to `input_of`, in order, with the event after it. It gives `Preedit` or `Insert` for the events that are about the input method, and nothing for the others. Do so also if no field wants the text: the window keeps the final texts in a queue.
- Call `stop` when the field ends a composition on its own, like after a click. The system then forgets the text, and no event comes back.

## What arrives

| Typed | `Input` |
| --- | --- |
| a letter | `Insert` |
| Option+E, E | `Preedit "´"`, `Insert "é"` |
| Option+E, J | `Preedit "´"`, `Insert "j"` with U+0301 |
| Option+E, Backspace | `Preedit "´"`, `Insert "´"`, and then Backspace as a key, which deletes it |
| a composition, then its choice | one `Preedit` for each change, then `Insert` |
| a composition, then all of it deleted | `Preedit` with an empty text |

`Insert` replaces the composition. Blood sends an empty composition before each final text, and `input_of` leaves that out.

## What the window of Blood 0.0.23 lacks

The first four can be seen by users. Those marked with * are in a test, the others are from reading the source of Blood.

1. **Replaced text.*** The system can say which text a new one replaces. Blood drops that range, so `replaces` is always `.None`. The accent menu of a held key adds the letter instead of replacing the first one, and so do corrections. We did not try the real menu.
2. **`KeyDown` for typed letters.** With a caret, a letter gives only its text. So `onKeyDown` cannot run before the text, and `preventDefault` cannot stop it. `KeyUp` does arrive.
3. **Own key bindings.** Blood drops the command that the system made from a key, like `moveToBeginningOfLine:`. Fields have to know the usual keys themselves.
4. **Long texts.*** Text is cut after 1,023 bytes, at the end of a character. At most 16 final texts wait for the next look at the events, more are lost.
5. **Text around the caret.** The system can only read the composition and not the text of the field, which some input methods use for better choices.
6. **Keeping a composition.*** If the system ends a composition and keeps its text, the event is the same as for deleted text. So `EndPreedit` never comes from here.
7. **Places in the text.** There is one rectangle for all of the composition, and the system cannot ask which letter is at a point.

All of them need a change in Blood, or a view of our own that answers the system instead.

## Tests

`pkg/coretext_ime_check` opens a real window that stays hidden. It puts keys into the queue of its own process, so the system handles them with the current keyboard layout as if they were typed. For compositions it makes the calls of an input method itself. Nothing is sent to other apps and the focus does not move.

Not tried: a real Japanese or Chinese input method, its candidate window on the screen, dictation and the emoji picker.
