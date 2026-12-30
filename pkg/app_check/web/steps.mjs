// What a user does in demos/first-app. Elements are named by their label or their text.

/** Of the window, in px. */
export const SIZE = [800, 600];

/** The steps after which the pixels are compared too, with the files for them. */
export const PICTURES = {
  'the app has started': 'started.png',
  'scrolled the list': 'scrolled.png',
  'a narrow window': 'narrow.png',
};

const click = name => [['point', name], ['press'], ['release']];
const add = text => [['type', text], ['enter']];

export const steps = [
  { name: 'the app has started', actions: [] },
  { name: 'the pointer is over a button', actions: [['point', 'More']] },
  { name: 'the button is pressed', actions: [['press']] },
  { name: 'the button has counted', actions: [['release']] },
  { name: 'the pointer has left', actions: [['point', null]] },
  { name: 'counted down below 0', actions: [...click('Less'), ...click('Less')] },
  { name: 'the field has the focus', actions: click('New entry') },
  { name: 'typed a text', actions: [['type', 'Buy milk']] },
  { name: 'deleted a letter', actions: [['backspace']] },
  { name: 'added with the button', actions: click('Add') },
  { name: 'added a long text with Enter', actions: [...click('New entry'), ...add('Call the dentist about the appointment that was moved to next week, and ask whether they have anything earlier')] },
  { name: 'more entries than fit', actions: Array.from({ length: 10 }, (_, i) => add(`Entry ${i + 1}`)).flat() },
  { name: 'scrolled the list', actions: [['point', 'Entries'], ['wheel', 130]] },
  { name: 'scrolled to the end', actions: [['wheel', 5000]] },
  { name: 'removed an entry', actions: click('Remove Entry 9') },
  { name: 'scrolled back', actions: [['wheel', -5000]] },
  { name: 'the key Tab gives the focus to a button', actions: [['tab']] },
  { name: 'Enter clicks it', actions: [['enter']] },
  { name: 'a narrow window', actions: [['resize', [420, 500]]] },
];
