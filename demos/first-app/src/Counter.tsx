import { useState } from 'react';
import { Button, Text, View } from '@blood-react/core';

const step = 'h-10 w-10 rounded-lg bg-slate-200 text-xl font-medium hover:bg-slate-300 active:bg-slate-400 focus-visible:bg-slate-300';

export function Counter() {
  const [count, setCount] = useState(0);
  return (
    <View className="flex items-center gap-4 rounded-xl border border-slate-200 bg-white p-4">
      <Text className="flex-1 font-medium">Counter</Text>
      <Button aria-label="Less" className={step} onClick={() => setCount(count - 1)}>−</Button>
      <Text aria-label="Count" className="w-16 text-center text-2xl font-semibold">{count}</Text>
      <Button aria-label="More" className={step} onClick={() => setCount(count + 1)}>+</Button>
    </View>
  );
}
