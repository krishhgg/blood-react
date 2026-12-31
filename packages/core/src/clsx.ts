/** What `clsx` takes: names, lists of names, objects whose keys count when their value is true, and anything false. */
export type ClassValue = string | number | bigint | boolean | null | undefined | readonly ClassValue[] | { readonly [name: string]: unknown };

/** Puts the names together that hold. The build knows this function, so it finds each list that can come out. */
export function clsx(...values: readonly ClassValue[]): string {
  const names: string[] = [];
  for (const value of values) {
    if (!value || value === true) continue;
    if (Array.isArray(value)) names.push(clsx(...value));
    else if (typeof value === 'object') names.push(...Object.entries(value).filter(([, holds]) => holds).map(([name]) => name));
    else names.push(String(value));
  }
  return names.filter(name => name !== '').join(' ');
}
