const esbuild = require('esbuild');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const production = process.argv[2] === 'production';
const otsLicenses = ['client', 'core'].map(name => {
  const license = readFileSync(path.join(projectRoot, 'node_modules', '@otskit', name, 'LICENSE'), 'utf8');
  return `/*!\n${license.trim()}\n*/`;
}).join('\n');

async function build() {
  const context = await esbuild.context({
    absWorkingDir: projectRoot,
    entryPoints: ['plugin/main.ts'],
    bundle: true,
    banner: { js: otsLicenses },
    plugins: [{
      name: 'worker-source',
      setup(build) {
        build.onResolve({ filter: /\?worker$/ }, args => {
          const workerPath = path.resolve(args.resolveDir, args.path.slice(0, -'?worker'.length));
          // esbuild writes this module ID into the bundle.
          const relativePath = path.relative(projectRoot, workerPath).split(path.sep).join('/');
          return { path: relativePath, namespace: 'worker-source' };
        });
        build.onLoad({ filter: /.*/, namespace: 'worker-source' }, async args => {
          const result = await esbuild.build({ absWorkingDir: projectRoot, entryPoints: [args.path], bundle: true, write: false,
            format: 'iife', target: 'es2018', metafile: true });
          return { contents: result.outputFiles[0].text, loader: 'text', watchFiles: Object.keys(result.metafile.inputs).map(file => path.resolve(projectRoot, file)) };
        });
      }
    }],
    loader: { '.svg': 'text' },
    external: ['obsidian', '@codemirror/*', '@lezer/*'],
    format: 'cjs',
    target: 'es2018',
    logLevel: 'info',
    sourcemap: production ? false : 'inline',
    treeShaking: true,
    outfile: 'main.js'
  });

  if (production) {
    await context.rebuild();
    await context.dispose();
  } else {
    await context.watch();
  }
}

build().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
