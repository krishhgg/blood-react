# The input method on the Mac

Contributors can check that dead keys and text that is not final yet reach the view as `Input`. No app uses the package yet.

## Sub-features

- `ime-dead-key` types letters and Option+E with real key events.
- `ime-composition` checks marked text, its selection, final text, their order, and the ranges and the rectangle that the system gets.
- `ime-focus` checks that a composition ends with the focus, without a late event.
- `ime-limits` records what the window of Blood keeps from us.

## How to get to it (user POV)

Run the tests from the checkout root on a Mac. [The input method on the Mac](../../../../docs/architecture/input-method.md) explains the design and lists what is missing.

## Driving it with Blood

Preconditions: Use macOS and Blood 0.0.23, and a keyboard layout named U.S., ABC or ABC – Extended.

- Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/coretext_ime_check/`. Expect 4 tests to pass, with zero skips and refusals.

## Gotchas

- With another layout the test of the dead key fails at `Keys.is_us()`. That says nothing about the code.
- The window stays hidden, but an icon may appear in the Dock for a moment.
- If only the test of the limits fails after an update of Blood, a limit is gone. Use that in `input_of`.
- The tests do not show a candidate window. Try that by hand in an app.
