// An app whose button throws. Its error has the same place in Node and in QuickJS.
export const brokenApp = `
render(
  <View onClick={() => log.push('view')}>
    <Button onClick={() => { throw new Error('broken'); }}>a</Button>
  </View>);`;

/** open-app.mjs puts five lines before that source. QuickJS names the column of `Error`, and V8 that of `new`. */
export const brokenPlace = { node: '(app.tsx:9:36)', quickjs: '(app.tsx:9:40)' };
