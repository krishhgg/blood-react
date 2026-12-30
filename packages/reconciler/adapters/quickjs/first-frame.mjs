// What `breact.js.spike.main` shows in its first frame.
import * as packages from 'react-of-this-bundle';
import { openBridgeRoot } from './bridge-root.mjs';

const { React, renderSync } = openBridgeRoot(packages, { fieldsOf: () => ({}) });
const h = React.createElement;

function Subtitle() {
  const [version, setVersion] = React.useState('?');
  React.useLayoutEffect(() => { setVersion(React.version); }, []);
  return `React ${version} on QuickJS-ng 0.19.0`;
}

renderSync(['Blood React', h(Subtitle, { key: 'subtitle' })]);
