import { Text, View } from '@blood-react/core';
import { Counter } from './Counter';
import { TodoList } from './TodoList';

export function App() {
  return (
    <View className="flex h-full flex-col gap-6 bg-slate-100 p-8 text-slate-900">
      <View>
        <Text className="text-3xl font-bold tracking-tight">First app</Text>
        <Text className="mt-1 text-sm text-slate-500">React and Tailwind, drawn by native code.</Text>
      </View>
      <Counter />
      <TodoList />
    </View>
  );
}
