import { useRef, useState } from 'react';
import { Button, ScrollView, Text, TextInput, View, type KeyEvent } from '@blood-react/core';

interface Todo {
  id: number;
  text: string;
}

export function TodoList({ entries = [] }: { entries?: string[] }) {
  const [todos, setTodos] = useState<Todo[]>(() => entries.map((text, i) => ({ id: i + 1, text })));
  const [text, setText] = useState('');
  const nextId = useRef(entries.length + 1);
  const isEmpty = text.trim() === '';

  function add() {
    if (isEmpty) return;
    setTodos([...todos, { id: nextId.current++, text: text.trim() }]);
    setText('');
  }

  function addOnEnter(event: KeyEvent) {
    // Enter also accepts what an input method suggests.
    if (event.key === 'Enter' && !event.isComposing) add();
  }

  return (
    <View className="flex min-h-0 flex-1 flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4">
      <View className="flex gap-3">
        <TextInput
          aria-label="New entry"
          className="h-10 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 focus:border-blue-600"
          placeholder="What is next?"
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={addOnEnter}
        />
        <Button
          className="h-10 rounded-lg bg-blue-600 px-5 font-medium text-white hover:bg-blue-500 active:bg-blue-700 focus-visible:bg-blue-500 disabled:bg-slate-300"
          disabled={isEmpty}
          onClick={add}
        >
          Add
        </Button>
      </View>
      <ScrollView aria-label="Entries" className="min-h-0 flex-1">
        {todos.length === 0 && <Text className="py-8 text-center text-slate-500">Nothing here yet.</Text>}
        {todos.map(todo => (
          <View key={todo.id} className="flex items-center gap-3 border-b border-slate-200 py-2">
            <Text className="min-w-0 flex-1 truncate">{todo.text}</Text>
            <Button
              aria-label={`Remove ${todo.text}`}
              className="rounded-md px-3 py-1 text-sm text-red-700 hover:bg-red-100 active:bg-red-200 focus-visible:bg-red-100"
              onClick={() => setTodos(todos.filter(({ id }) => id !== todo.id))}
            >
              Remove
            </Button>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
