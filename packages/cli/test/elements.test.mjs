// The elements and their events, in whole apps on the reference model of the host.
import assert from 'node:assert/strict';
import test from 'node:test';
import { C } from '../../core/test/window.mjs';
import { selectionIn, typeOver } from '../../reconciler/test/record-sim.mjs';
import { open } from './open-app.mjs';

const kindsOf = node => [node.kind, node.text, ...node.children.map(kindsOf)];
const textIn = (window, label) => window.labelled(label).text;

test('elements become nodes: strings stay apart, and a Text in a Text is a span', async () => {
  const window = await open(`render(
    <View>Count: {3}<Text className="p-1">a <Text className="font-bold">b{'c'}</Text></Text><Button>d</Button><TextInput /><ScrollView>e</ScrollView></View>);`);
  const { NODE_KIND_VIEW: view, NODE_KIND_TEXT: text, NODE_KIND_TEXT_SPAN: span, NODE_KIND_INPUT: input, NODE_KIND_SCROLL_VIEW: scroll } = C;
  assert.deepEqual(kindsOf(window.tree[0]), [view, '', [view, '',
    [text, 'Count: '], [text, '3'], [view, '', [text, 'a '], [span, '', [text, 'b'], [text, 'c']]], [view, '', [text, 'd']], [input, ''], [scroll, '', [text, 'e']]]]);
  assert.deepEqual(window.styleOf(window.find('bc')), { 'font-weight': 700 });
  assert.equal(window.styleOf(window.find('e'))['overflow-y'], 5);
});

// One window for each test, because the native lane mounts its root once.
for (const [what, source, error] of [
  ['a box in a text', '<Text><View /></Text>', /View is inside of a Text/],
  ['a box style in a line of text', '<Text>a<Text className="p-1">b</Text></Text>', /can only have a font and a color, and "p-1" sets more/],
  ['a style', '<View style={{ width: 1 }} />', /View has no prop "style"/],
  ['a label in a line of text', '<Text>a<Text aria-label="x">b</Text></Text>', /cannot have an aria-label/],
  ['a handler that never runs', '<Text onFocus={() => {}}>a</Text>', /Text has no prop "onFocus"/],
  ['a prop that does not exist', '<Button onclick={() => {}} />', /Button has no prop "onclick"/],
]) {
  test(`what an element cannot have is an error: ${what}`, async () => {
    const window = await open(`
      import { Component } from 'react';
      class Boundary extends Component {
        state = { text: '' };
        static getDerivedStateFromError({ message }) { return { text: message }; }
        render() { return this.state.text || this.props.children; }
      }
      console.error = () => {};
      render(<Boundary>${source}</Boundary>);`);
    assert.match(window.textOf(window.nodes[0]), error);
  });
}

test('a click goes up through the handlers, with its place', async () => {
  const window = await open(`
    const on = name => event => { log.push([name, event.type, event.target.id, event.currentTarget.id, event.clientX, event.clientY]); };
    render(<View id="top" onClick={on('top')}><View id="wall" onClick={event => { on('wall')(event); event.stopPropagation(); }}><Button id="b" onClick={on('b')}>b</Button></View>
      <Text id="t" onClick={on('t')}>t</Text></View>);`);
  await window.click(window.find('b'));
  assert.deepEqual(window.log.splice(0), [['b', 'click', 'b', 'b', 1, 2], ['wall', 'click', 'b', 'wall', 1, 2]]);
  await window.click(window.find('t'));
  assert.deepEqual(window.log.splice(0).map(([name]) => name), ['t', 'top']);
  // Down on one and up on the other is a click on what is around both.
  await window.point(window.find('b'));
  await window.press();
  await window.point(window.find('t'));
  await window.release();
  assert.deepEqual(window.log.map(([name, , target]) => [name, target]), [['top', 'top']]);
});

test('each event sees what the one before it changed, even if both come at once', async () => {
  const window = await open(`
    function App() {
      const [count, setCount] = useState(0);
      const [text, setText] = useState('');
      return <><Button onClick={() => { log.push(count); setCount(count + 1); }}>more</Button>
        <TextInput aria-label="text" value={text} onChange={event => setText(event.target.value)} /><Button onClick={() => log.push(text)}>add</Button></>;
    }
    render(<App />);`);
  const more = window.find('more');
  await window.atOnce(async () => { for (let i = 0; i < 3; i++) await window.click(more); });
  assert.deepEqual(window.log.splice(0), [0, 1, 2]);
  await window.click(window.labelled('text'));
  await window.atOnce(async () => {
    window.edit(input => typeOver(input, 'a'));
    window.edit(input => typeOver(input, 'b'));
    await window.click(window.find('add'));
  });
  assert.deepEqual(window.log, ['ab']);
});

test('a disabled button does nothing, and the right button does not click', async () => {
  const window = await open(`render(<View onClick={() => log.push('view')}><Button disabled onClick={() => log.push('off')}>off</Button><Button className="active:pt-1" onClick={() => log.push('on')}>on</Button></View>);`);
  await window.click(window.find('off'));
  assert.deepEqual(window.log, []);
  assert.equal(window.focused, undefined);
  const on = window.find('on');
  window.button = C.POINTER_BUTTON_RIGHT;
  await window.point(on);
  await window.press();
  assert.deepEqual(window.styleOf(window.live(on))['padding-top'], undefined, 'it looks pressed');
  await window.release();
  assert.deepEqual(window.log, []);
  window.button = C.POINTER_BUTTON_LEFT;
  await window.press();
  window.button = C.POINTER_BUTTON_RIGHT;
  await window.release();
  assert.deepEqual(window.log, [], 'the left button is still down');
  window.button = C.POINTER_BUTTON_LEFT;
  await window.release();
  assert.deepEqual(window.log, ['on', 'view']);
});

test('Enter and Space click a button that has the focus', async () => {
  const window = await open(`render(<><Button onClick={() => log.push('a')}>a</Button><Button onClick={() => log.push('b')} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}>b</Button></>);`);
  await window.tab();
  await window.keyDown('Enter');
  assert.deepEqual(window.log.splice(0), ['a']);
  await window.keyDown(' ');
  await window.keyDown(' ', { key_flags: C.KEY_FLAG_REPEAT });
  assert.deepEqual(window.log, []);
  await window.keyUp(' ');
  assert.deepEqual(window.log.splice(0), ['a']);
  await window.keyDown(' ');
  await window.tab();
  await window.keyDown(' ', { key_flags: C.KEY_FLAG_REPEAT });
  await window.keyUp(' ');
  assert.deepEqual(window.log, [], 'the focus went away in between');
  await window.tab();
  await window.keyDown(' ');
  await window.tab();
  await window.tab();
  await window.keyUp(' ');
  assert.deepEqual(window.log, [], 'the focus went away and came back');
  await window.tab();
  await window.keyDown('Enter');
  assert.deepEqual(window.log, [], 'the app prevented it');
});

test('a button that is disabled while it has the focus does nothing more', async () => {
  const window = await open(`
    function App() {
      const [isOff, setOff] = useState(false);
      return <Button disabled={isOff} onClick={() => { log.push('click'); setOff(true); }} onKeyDown={event => log.push(event.key)}>a</Button>;
    }
    render(<App />);`);
  await window.tab();
  await window.keyDown('Enter');
  await window.keyDown('Enter');
  assert.deepEqual(window.log, ['Enter', 'click']);
});

test('focus and blur are told, also to what is around', async () => {
  const window = await open(`
    const on = name => ({ onFocus: event => log.push(name + ' ' + event.type + ' ' + event.target.id), onBlur: event => log.push(name + ' ' + event.type) });
    render(<View {...on('view')}><TextInput id="i" {...on('input')} /><Button id="b">b</Button></View>);`);
  await window.tab();
  await window.tab();
  assert.deepEqual(window.log, ['input focus i', 'view focus i', 'input blur', 'view blur', 'view focus b']);
});

test('an uncontrolled input keeps what is typed', async () => {
  const window = await open(`
    function App() {
      const ref = useRef(null);
      return <><TextInput aria-label="name" ref={ref} defaultValue="ab" placeholder="Name" onChange={event => log.push(event.target.value)} />
        <Button onClick={() => { log.push('was ' + ref.current.value); ref.current.value = ''; }}>clear</Button></>;
    }
    render(<App />);`);
  const input = window.labelled('name');
  assert.equal(input.props.get('placeholder').value, 'Name');
  assert.equal(input.text, 'ab');
  await window.click(input);
  window.edit(({ edit_rev }) => ({ edit_rev, text: 'ab', ...selectionIn('ab', 2) }));
  window.edit(({ edit_rev }) => ({ edit_rev: edit_rev + 1n, text: 'ab', ...selectionIn('ab', 0) }));
  window.edit(({ edit_rev }) => ({ edit_rev: edit_rev + 1n, text: 'ab', ...selectionIn('ab', 2) }));
  await window.type('cd');
  assert.deepEqual(window.log.splice(0), ['abc', 'abcd'], 'a new selection is no change');
  await window.click(window.find('clear'));
  assert.deepEqual(window.log, ['was abcd']);
  assert.equal(textIn(window, 'name'), '');
});

test('a controlled input shows what React says', async () => {
  const window = await open(`
    function App() {
      const [text, setText] = useState('');
      return <><TextInput aria-label="upper" value={text} onChange={event => { log.push(event.target.value); if (!event.target.value.includes('!')) setText(event.target.value.toUpperCase()); }} />
        <TextInput aria-label="fixed" value="fixed" readOnly /><Text>{'shows ' + text}</Text><Button onClick={() => setText('')}>clear</Button></>;
    }
    render(<App />);`);
  await window.click(window.labelled('upper'));
  await window.type('ab!c');
  assert.deepEqual(window.log, ['a', 'Ab', 'AB!', 'ABc']);
  assert.equal(textIn(window, 'upper'), 'ABC');
  window.find('shows ABC');
  await window.click(window.find('clear'));
  assert.equal(textIn(window, 'upper'), '');
  assert.equal(window.labelled('fixed').props.get('readOnly').value, true);
  await window.click(window.labelled('fixed'));
  await window.type('x');
  assert.equal(textIn(window, 'fixed'), 'fixed');
});

test('a text area is a field too, with many lines', async () => {
  const window = await open(`
    function App() {
      const [text, setText] = useState('one\\ntwo');
      return <View onKeyDown={event => log.push(event.key)}><TextArea aria-label="notes" placeholder="Notes" value={text}
        onKeyDown={event => { if (event.key === '#') event.preventDefault(); }}
        onChange={event => { log.push(event.target.value); if (!event.target.value.includes('!')) setText(event.target.value); }} /></View>;
    }
    render(<App />);`);
  const area = window.labelled('notes');
  assert.equal(area.kind, C.NODE_KIND_TEXT_AREA);
  assert.equal(area.text, 'one\ntwo');
  assert.equal(area.props.get('placeholder').value, 'Notes');
  assert.ok(area.a11y.state_flags & C.A11Y_STATE_MULTILINE);
  await window.tab();
  assert.equal(window.focused, area);
  window.edit(({ edit_rev }) => ({ edit_rev: edit_rev + 1n, text: 'one\ntwo\n', ...selectionIn('one\ntwo\n', 8) }));
  await window.type('!#');
  assert.deepEqual(window.log, ['one\ntwo\n', '!', 'one\ntwo\n!', '#']);
  assert.equal(textIn(window, 'notes'), 'one\ntwo\n');
});

test('keys reach the app before the input, which can prevent them', async () => {
  const window = await open(`
    render(<View onKeyDown={event => log.push(event.key + (event.shiftKey ? '+shift' : '') + (event.isComposing ? '+composing' : '') + (event.defaultPrevented ? ' prevented' : ''))}>
      <TextInput aria-label="digits" onKeyDown={event => { if (event.key < '0' || event.key > '9') event.preventDefault(); }} />
      <TextInput aria-label="free" /></View>);`);
  await window.click(window.labelled('digits'));
  await window.type('1a2');
  assert.equal(textIn(window, 'digits'), '12');
  assert.deepEqual(window.log.splice(0), ['1', 'a prevented', '2']);
  await window.click(window.labelled('free'));
  await window.keyDown('A', { mods: C.MOD_SHIFT, key_flags: C.KEY_FLAG_IS_COMPOSING });
  assert.deepEqual(window.log, ['A+shift+composing']);
  assert.equal(window.labelled('free').prevent_default_mask, 0);
});

test('a handler that comes later does not leave a key without its answer', async () => {
  const window = await open(`
    function App() {
      const [step, setStep] = useState(0);
      const handlers = [undefined, event => { event.preventDefault(); log.push(event.key); }, undefined];
      return <><TextInput aria-label="late" onKeyDown={handlers[step]} /><TextInput aria-label="early" onKeyDown={handlers[1 - step]} /><Button onClick={() => setStep(1)}>next</Button></>;
    }
    render(<App />);`);
  await window.click(window.find('next'));
  await window.click(window.labelled('late'));
  await window.type('a');
  assert.deepEqual([window.log.splice(0), textIn(window, 'late')], [['a'], 'a']);
  await window.click(window.labelled('early'));
  await window.type('b');
  assert.deepEqual([window.log, textIn(window, 'early')], [[], 'b']);
});

test('events for what React has removed are dropped, and a rejected commit loses nothing', async () => {
  const window = await open(`
    function App() {
      const [items, setItems] = useState(['a', 'b']);
      return items.map(item => <Button key={item} className="hover:p-1" onClick={() => setItems(items.filter(each => each !== item))}>{item}</Button>);
    }
    render(<App />);`);
  const [a, b] = ['a', 'b'].map(text => window.find(text));
  await window.point(a);
  await window.press();
  window.lane.damage = 1; // The commit that removes "a" does not arrive.
  await window.release();
  assert.equal(window.live(a) && window.textOf(window.nodes[0]), 'b');
  assert.equal(window.sim.structural_epoch, 2n);
  await window.click(window.find('b'));
  assert.equal(window.textOf(window.nodes[0]), '');
  assert.ok(b);
});
