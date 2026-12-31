// The states of elements, in whole apps on the reference model of the host.
import assert from 'node:assert/strict';
import test from 'node:test';
import { STYLE_PROPERTIES } from '../../../style/v1/constants.ts';
import { C } from '../../core/test/window.mjs';
import { open } from './open-app.mjs';

/** As in `p-1`. */
const padding = (window, node) => window.styleOf(window.live(node))['padding-top'] / 4;

const keyword = (property, name) => STYLE_PROPERTIES[property].accepts.enum[name];

test('hover, active and focus change the style without React', async () => {
  const window = await open(`
    function App() {
      log.push('render');
      return (
        <View className="p-1 hover:p-2 active:p-3">
          <Button className="p-1 hover:p-2 active:p-3 focus:p-4 focus-visible:p-5">in</Button>
          <Button className="hover:m-1">out</Button>
          <Text>aside</Text>
        </View>
      );
    }
    render(<App />);`);
  const button = window.find('in');
  const view = window.find('inoutaside');
  const now = () => [padding(window, view), padding(window, button)];
  assert.deepEqual(now(), [1, 1]);
  await window.point(button);
  assert.deepEqual(now(), [2, 2]);
  await window.press();
  assert.deepEqual(now(), [3, 3], 'active comes after focus in Tailwind, and there is no focus-visible by a press');
  await window.point(window.find('out'));
  assert.deepEqual(now(), [3, 3], 'the press goes on outside');
  await window.point(window.find('aside'));
  await window.release();
  assert.deepEqual(now(), [2, 4]);
  await window.point(null);
  assert.deepEqual(now(), [1, 4]);
  await window.tab();
  assert.deepEqual(now(), [1, 1]);
  await window.tab();
  assert.deepEqual(now(), [1, 5], 'a key brought the focus');
  await window.keyDown(' ');
  assert.deepEqual(now(), [1, 3]);
  await window.keyUp(' ');
  assert.deepEqual(now(), [1, 5]);
  assert.deepEqual(window.log, ['render']);
});

test('the pointer can leave while no class asks for it', async () => {
  const window = await open(`
    function App() {
      const [step, setStep] = useState(0);
      return <><Text className={step === 1 ? 'p-1' : 'p-1 hover:p-2'}>a</Text><Button onFocus={() => setStep(step + 1)}>b</Button><Button onFocus={() => setStep(step + 1)}>c</Button></>;
    }
    render(<App />);`);
  const text = window.find('a');
  await window.point(text);
  assert.equal(padding(window, text), 2);
  await window.tab();
  assert.equal(padding(window, text), 1);
  await window.point(null);
  await window.tab();
  assert.equal(padding(window, text), 1);
});

test('a class wins over what the element has of its own', async () => {
  const window = await open(`render(<><ScrollView className="overflow-y-hidden">a</ScrollView><Button className="text-end">b</Button><ScrollView>c</ScrollView></>);`);
  const [a, b, c] = ['a', 'b', 'c'].map(text => window.styleOf(window.find(text)));
  assert.equal(a['overflow-y'], keyword('overflow-y', 'hidden'));
  assert.equal(b['text-align'], keyword('text-align', 'end'));
  assert.equal(c['overflow-y'], keyword('overflow-y', 'auto'));
});

test('a press that ends elsewhere ends, also outside of the window', async () => {
  const window = await open(`render(<><Button className="p-1 active:p-3">in</Button><Text>aside</Text></>);`);
  const button = window.find('in');
  await window.point(button);
  await window.press();
  await window.point(window.find('aside'));
  assert.equal(padding(window, button), 3);
  await window.release();
  assert.equal(padding(window, button), 1);
  await window.point(button);
  await window.press();
  await window.point(null);
  assert.equal(padding(window, button), 3);
  await window.release();
  assert.equal(padding(window, button), 1);
});

test('a press is over when the pointer comes back without the button', async () => {
  const window = await open(`render(<Button className="p-1 hover:p-2 active:p-3">in</Button>);`);
  const button = window.find('in');
  await window.point(button);
  await window.press();
  await window.point(null);
  window.isDown = false; // The host never heard of the end.
  await window.point(button);
  assert.equal(padding(window, button), 2);
});

test('a press on a field shows its focus, as in a browser', async () => {
  const window = await open(`render(<><TextInput aria-label="field" className="p-1 focus-visible:p-2" /><Button className="p-1 focus-visible:p-2">b</Button></>);`);
  const [field, button] = [window.labelled('field'), window.find('b')];
  await window.click(field);
  assert.equal(padding(window, field), 2);
  await window.click(button);
  assert.deepEqual([padding(window, field), padding(window, button)], [1, 1]);
});

test('a disabled button takes the press without a click, as in Chrome', async () => {
  const window = await open(`render(<View className="p-1 active:p-3"><Button disabled className="p-1 active:p-3 disabled:active:p-4" onClick={() => log.push('off')}>off</Button><Button disabled className="p-1 active:p-3">plain</Button></View>);`);
  const [off, plain] = [window.find('off'), window.find('plain')];
  const view = window.pathOf(off)[1];
  await window.point(off);
  await window.press();
  assert.deepEqual([padding(window, view), padding(window, off)], [3, 4]);
  await window.release();
  assert.deepEqual([padding(window, view), padding(window, off)], [1, 1]);
  await window.point(plain);
  await window.press();
  assert.equal(padding(window, plain), 3);
  await window.release();
  assert.deepEqual(window.log, []);
});

test('className can be nothing', async () => {
  const window = await open(`render(<View><Text className={false && 'p-1'}>a</Text><Text className={null}>b</Text><Text className>c</Text><Text className={log.length && 'p-1'}>d</Text></View>);`);
  assert.equal(window.textOf(window.nodes[0]), 'abcd');
  for (const text of 'abcd') assert.equal(window.styleOf(window.find(text))['padding-top'], undefined);
});

test('disabled comes from the prop', async () => {
  const window = await open(`
    function App() {
      const [isOff, setOff] = useState(false);
      return <><Button className="p-1 disabled:p-2" disabled={isOff}>a</Button><Button onClick={() => setOff(!isOff)}>b</Button></>;
    }
    render(<App />);`);
  const first = window.find('a');
  assert.equal(padding(window, first), 1);
  await window.click(window.find('b'));
  assert.equal(padding(window, first), 2);
  assert.equal(window.live(first).props.get('disabled').value, true);
  assert.equal(window.live(first).a11y.state_flags, C.A11Y_STATE_DISABLED);
});

test('the width counts from the first frame, and after a new size', async () => {
  const window = await open(`render(<Text className="p-1 md:p-2 lg:p-3">a</Text>);`);
  const text = window.find('a');
  assert.equal(padding(window, text), 2, 'the window starts with 800 px');
  assert.ok(window.lane.log.indexOf('present') > window.lane.log.lastIndexOf('chunk'), 'a frame was asked for before the width was known');
  window.lane.checkFrame = () => {
    const { width_milli } = window.sim.viewport;
    assert.equal(padding(window, text), width_milli >= 1_024_000 ? 3 : width_milli >= 768_000 ? 2 : 1, 'a frame has the classes of another width');
  };
  for (const [width, expected] of [[1024, 3], [1023, 2], [767, 1]]) {
    await window.resize(width);
    assert.equal(padding(window, text), expected, `${width} px`);
  }
});

test('an app without widths never measures', async () => {
  const window = await open(`render(<Text className="p-1">a</Text>);`);
  assert.ok(!window.lane.log.includes('measure'));
});

test('dark can be set and changed, also for what comes later', async () => {
  const window = await open(`
    const root = render(<App />, { isDark: true });
    function App() {
      const [count, setCount] = useState(0);
      return <><Button onClick={() => { setCount(count + 1); root.setDark(false); }}>more</Button>{Array.from({ length: count + 1 }, (_, i) => <Text key={i} className="p-1 dark:p-2">{'n' + i}</Text>)}</>;
    }`);
  assert.equal(padding(window, window.find('n0')), 2);
  await window.click(window.find('more'));
  assert.deepEqual(['n0', 'n1'].map(text => padding(window, window.find(text))), [1, 1]);
});

test('a tree that React made before a change to dark and placed after it is dark', async () => {
  const window = await open(`
    import { startTransition } from 'react';
    const Heavy = () => { log.push('made'); return <><View><Text className="p-1 dark:p-2">early</Text><Text className="p-1 dark:p-2">too</Text></View><Text className="p-1 dark:p-2">last</Text></>; };
    const Slow = () => { if (log.length === 1) globalThis.midway(); return null; };
    function App() {
      const [isOpen, setOpen] = useState(false);
      return <><Button onClick={() => startTransition(() => setOpen(true))}>open</Button>{isOpen && <View><Heavy /><Slow /></View>}</>;
    }
    const root = render(<App />);
    globalThis.midway = () => { log.push('midway'); root.setDark(true); };`);
  await window.click(window.find('open'));
  assert.deepEqual(window.log, ['made', 'midway']);
  assert.deepEqual(['early', 'too', 'last'].map(text => padding(window, window.find(text))), [2, 2, 2]);
});

test('a class list that the build did not see is an error of the component, not nothing', async () => {
  const window = await open(`
    import { Component } from 'react';
    class Boundary extends Component {
      state = { text: '' };
      static getDerivedStateFromError({ message }) { return { text: message }; }
      render() { return this.state.text ? <Text>{this.state.text}</Text> : this.props.children; }
    }
    const props = JSON.parse('{ "className": "p-1 m-7" }');
    console.error = text => log.push(text);
    render(<Boundary><View {...props} /></Boundary>);`);
  assert.match(window.textOf(window.nodes[0]), /did not see the class list "p-1 m-7"/);
  assert.equal(window.log.length, 1);
});

test('a press on a text area shows its focus, as in a browser', async () => {
  const window = await open(`render(<TextArea aria-label="notes" className="p-1 focus-visible:p-2" />);`);
  const notes = window.labelled('notes');
  await window.click(notes);
  assert.equal(padding(window, notes), 2);
});
