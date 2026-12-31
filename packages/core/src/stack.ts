/** Gives errors the place in the app's source. The build puts this before everything else in the file. */

/** The parts of a line of the file that come from the app: column, source, line and column there, for one after the other. The source is -1 where they end. */
export interface SourceMapTable {
  readonly sources: readonly string[];
  readonly lines: Readonly<Record<number, readonly number[]>>;
}

interface CallSite {
  getFunctionName(): string | null;
  getFileName(): string | null;
  getLineNumber(): number | null;
  getColumnNumber(): number | null;
}

type StackConstructor = Omit<ErrorConstructor, 'prepareStackTrace'> & { prepareStackTrace?: (error: unknown, sites: readonly CallSite[]) => unknown };

export function mapStacks({ sources, lines }: SourceMapTable): void {
  const errors = Error as unknown as StackConstructor;
  let ownFile: string | null = null;
  errors.prepareStackTrace = (_error, sites) => { ownFile = sites[0]?.getFileName() ?? null; };
  void new Error().stack;

  const placeOf = (file: string | null, line: number, column: number): string => {
    const parts = file === ownFile ? lines[line] : undefined;
    if (parts) {
      let at = -1;
      for (let i = 0; i < parts.length && parts[i]! <= column; i += 4) at = i;
      if (at !== -1 && parts[at + 1] !== -1) return `${sources[parts[at + 1]!]!}:${parts[at + 2]!}:${parts[at + 3]!}`;
    }
    return `${file}:${line}:${column}`;
  };
  errors.prepareStackTrace = (_error, sites) => sites.map(site => {
    const name = site.getFunctionName() || '<anonymous>';
    const line = site.getLineNumber();
    return `    at ${name} (${line === null ? 'native' : placeOf(site.getFileName(), line, site.getColumnNumber() ?? 1)})\n`;
  }).join('');
}
