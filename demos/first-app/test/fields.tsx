// Fields that React changes while someone types into them, for pkg/app_check. The app writes down each event that
// its handlers get.
import { useState } from 'react';
import { ScrollView, Text, TextArea, TextInput, View, render, type ElementEvent, type KeyEvent } from '@blood-react/core';

declare const console: { log(text: string): void };

const write = ({ type, target }: ElementEvent, more = '') => { console.log(`${type} ${target.id} ${JSON.stringify(target.value)}${more}`); };

const writeKey = (event: KeyEvent) => {
  const names = [event.shiftKey && 'shift', event.altKey && 'alt', event.metaKey && 'meta', event.repeat && 'repeat', event.isComposing && 'composing'];
  write(event, ` ${[event.key, ...names.filter(Boolean)].join(' ')}`);
};

const look = 'h-8 w-64 rounded border border-slate-400 bg-white px-2 text-base focus:border-blue-600';

/** A field whose text is what `accept` makes of it. */
function Controlled({ name, accept }: { name: string; accept: (text: string) => string }) {
  const [text, setText] = useState('');
  return <TextInput id={name} aria-label={name} className={look} value={text} onChange={event => { write(event); setText(accept(event.target.value)); }} />;
}

/** Enter sends the text and clears the field. */
function Message() {
  const [text, setText] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const send = (event: KeyEvent) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    setSent([...sent, text]);
    setText('');
  };
  return (
    <View className="flex flex-col gap-2">
      <TextInput id="message" aria-label="message" className={look} placeholder="Message" value={text} onKeyDown={send}
        onChange={event => { write(event); setText(event.target.value); }} />
      <ScrollView className="h-12 w-64 bg-white">{sent.map((each, i) => <Text key={i}>{each}</Text>)}</ScrollView>
    </View>
  );
}

function Notes() {
  const [text, setText] = useState('');
  return (
    <TextArea id="notes" aria-label="notes" className="h-24 w-64 border border-slate-400 bg-white px-2 text-base" value={text}
      onChange={event => { write(event); setText(event.target.value); }} />
  );
}

render(
  <View className="flex h-full flex-col gap-4 bg-slate-100 p-4" onClick={write} onKeyDown={writeKey} onFocus={write} onBlur={write}>
    <Controlled name="upper" accept={text => text.toUpperCase()} />
    <Controlled name="short" accept={text => text.slice(0, 5)} />
    <Controlled name="digits" accept={text => text.replace(/\D/g, '')} />
    <Message />
    <TextInput id="free" aria-label="free" className={look} defaultValue="one two" onChange={write} />
    <Notes />
  </View>,
);
