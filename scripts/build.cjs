const esbuild = require('esbuild');
const path = require('node:path');

const production = process.argv[2] === 'production';

async function build() {
  const context = await esbuild.context({
    entryPoints: ['plugin/main.ts'],
    bundle: true,
    plugins: [{
      name: 'worker-source',
      setup(build) {
        build.onResolve({ filter: /\?worker$/ }, args => ({
          path: path.resolve(args.resolveDir, args.path.slice(0, -'?worker'.length)), namespace: 'worker-source'
        }));
        build.onLoad({ filter: /.*/, namespace: 'worker-source' }, async args => {
          const result = await esbuild.build({ entryPoints: [args.path], bundle: true, write: false, format: 'iife', target: 'es2018', metafile: true });
          return { contents: result.outputFiles[0].text, loader: 'text', watchFiles: Object.keys(result.metafile.inputs).map(file => path.resolve(file)) };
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
