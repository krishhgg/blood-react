# The input method on the Mac

Contributors can check from outside that dead keys and the text of input methods come out of the window of `pkg/host` as `Input`. The checks share no code with the driver and the tests of that package.

## Sub-features

- `ime-dead-key` types letters and Option+E with real key events, also when several keys wait at once.
- `ime-composition` checks marked text, its selection, final text, their order, and the ranges and the rectangle that the system gets.
- `ime-focus` checks that a composition ends with its field, without a late event, and that final text stays.
- `ime-limits` sends texts of up to 300,000 bytes, and 1,000 texts between two looks at the events.

## How to get to it (user POV)

Run the tests from the checkout root on a Mac. In a text field, a user gets the same with Option+E and then E.

## Driving it with Blood

Preconditions: Use macOS and Blood 0.0.23, and a keyboard layout named U.S., ABC or ABC – Extended.

- Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/coretext_ime_check/`. Expect 7 tests to pass, with zero skips and refusals, and no line that starts with `LEFT OUT`.

## Gotchas

- With another layout the four tests with keys test nothing. They print `LEFT OUT` with the name of the layout.
- The window stays hidden, but an icon may appear in the Dock for a moment.
- The tests do not show a candidate window, and no real Japanese or Chinese input method takes part. Try that by hand in an app.
