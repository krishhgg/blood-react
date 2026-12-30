# Third-party notices

Blood React vendors or bundles the components listed below. The private
[React 18](packages/reconciler/adapters/react18/pnpm-lock.yaml) and
[React 19](packages/reconciler/adapters/react19/pnpm-lock.yaml) test installations
also use the same React, react-reconciler and scheduler versions as the spike
fixtures. The React 18 lockfile additionally resolves `loose-envify@1.4.0`
and `js-tokens@4.0.0` (both MIT). Contributors install these dependencies
locally. Their source is not included in the adapter directories.

The build tool in [`packages/tailwind`](packages/tailwind/pnpm-lock.yaml) installs
`tailwindcss@4.3.5`, `@csstools/css-calc@3.4.4`, `@csstools/css-color-parser@4.2.8`,
`@csstools/css-parser-algorithms@4.0.3`, `@csstools/css-tokenizer@4.0.3` (all MIT) and
`@csstools/color-helpers@6.1.3` (MIT-0) from its lockfile. Their source is not in this
repository, and they are not part of any app.

## QuickJS-ng (`v0.19.0`)

- **Location:** `third_party/quickjs-ng/`
- **Upstream:** https://github.com/quickjs-ng/quickjs (`v0.19.0`)
- **Tarball SHA-256:** `99e20b45dc75293abad3a795957de1a5302e16bdbc707c93550aaf20c9891baf`
- **License:** MIT

```text
The MIT License (MIT)

Copyright (c) 2017-2026 Fabrice Bellard
Copyright (c) 2017-2024 Charlie Gordon
Copyright (c) 2023-2026 Ben Noordhuis
Copyright (c) 2023-2026 Saúl Ibarra Corretgé

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## React 18.3.1 spike fixture (`react`, `react-reconciler`, `scheduler`)

- **Bundled artifact:** `pkg/js/fixtures/react18_3_1_spike.bundle.js` (`113,808` bytes)
- **Artifact SHA-256:** `306652249e7763e40f5b24d16b71d86ffe24c3052a857c92c5325006fd76951d`
- **Entry source:** `pkg/js/fixtures/react_spike_harness.mjs` (SHA-256 `cdc6cdbcb8d79a355e7f1ef67f793d0f08c566e9c63711df4139aed6bfd65431`)
- **Upstream repository:** https://github.com/facebook/react
- **Bundled packages:**
  - `react@18.3.1` (`react/cjs/react.production.min.js`)
  - `react-reconciler@0.29.2` (`react-reconciler/cjs/react-reconciler.production.min.js`, `react-reconciler/cjs/react-reconciler-constants.production.min.js`)
  - `scheduler@0.23.2` (`scheduler/cjs/scheduler.production.min.js`)
- **Reproducible build inputs:** Install the pinned packages in an isolated temporary workspace with `npm install --no-save --exact react@18.3.1 react-reconciler@0.29.2 scheduler@0.23.2`, then bundle `pkg/js/fixtures/react_spike_harness.mjs` in production mode using `esbuild` as a minified IIFE with trailing legal comments (`NODE_ENV=production npx esbuild pkg/js/fixtures/react_spike_harness.mjs --bundle --minify --format=iife --target=es2020 --legal-comments=eof --define:process.env.NODE_ENV='"production"' --outfile=pkg/js/fixtures/react18_3_1_spike.bundle.js`).
- **License:** MIT

```text
MIT License

Copyright (c) Facebook, Inc. and its affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## React 19.3.1 spike fixture (`react`, `react-reconciler`, `scheduler`)

- **Bundled artifact:** `pkg/js/fixtures/react19_3_1_spike.bundle.js` (`153,904` bytes)
- **Artifact SHA-256:** `8b5d68e558b0295fca1c8e46a6b0951746f09892278faaa701e471a528b39bec`
- **Entry source:** `pkg/js/fixtures/react_spike_harness.mjs` (SHA-256 `cdc6cdbcb8d79a355e7f1ef67f793d0f08c566e9c63711df4139aed6bfd65431`)
- **Upstream repository:** https://github.com/facebook/react
- **Bundled packages:**
  - `react@19.3.1` (`react/cjs/react.production.js`)
  - `react-reconciler@0.34.0` (`react-reconciler/cjs/react-reconciler.production.js`, `react-reconciler/cjs/react-reconciler-constants.production.js`)
  - `scheduler@0.28.0` (`scheduler/cjs/scheduler.production.js`)
- **Reproducible build inputs:** Install the pinned packages in an isolated temporary workspace with `npm install --no-save --exact react@19.3.1 react-reconciler@0.34.0 scheduler@0.28.0`, then bundle `pkg/js/fixtures/react_spike_harness.mjs` in production mode using `esbuild` as a minified IIFE with trailing legal comments (`NODE_ENV=production npx esbuild pkg/js/fixtures/react_spike_harness.mjs --bundle --minify --format=iife --target=es2020 --legal-comments=eof --define:process.env.NODE_ENV='"production"' --outfile=pkg/js/fixtures/react19_3_1_spike.bundle.js`).
- **License:** MIT

```text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Unicode Character Database

- **Generated file:** `pkg/text/src/unicode_tables.blood`, written by `scripts/gen-text-tables.mjs`
- **Upstream data:** https://www.unicode.org/Public/17.0.0/ucd/, version 17.0.0. The script lists the files it reads.
- **License:** Unicode License v3 (https://www.unicode.org/license.txt)

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```
