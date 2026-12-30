// The first app with entries from the start, for pkg/app_check: scrolling, removing and the key Tab.
import { View, render } from '@blood-react/core';
import { Counter } from '../src/Counter';
import { TodoList } from '../src/TodoList';

const entries = Array.from({ length: 12 }, (_, i) => `Entry ${i}`);
entries[1] = 'Call the dentist about the appointment that was moved to next week, and ask whether they have anything earlier';

render(
  <View className="flex h-full flex-col gap-6 bg-slate-100 p-8 text-slate-900">
    <Counter />
    <TodoList entries={entries} />
  </View>,
);
