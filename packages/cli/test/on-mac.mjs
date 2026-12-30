// Makes Node say that it runs on a Mac. esbuild still has to find its own program.
import { createRequire } from 'node:module';

const esbuild = createRequire(createRequire(import.meta.url).resolve('esbuild'));
process.env.ESBUILD_BINARY_PATH = esbuild.resolve(`@esbuild/${process.platform}-${process.arch}/bin/esbuild`);
Object.defineProperty(process, 'platform', { value: 'darwin' });
