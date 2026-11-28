const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { createHash } = require('node:crypto');

const project = path.resolve(__dirname, '..');
const source = path.resolve(process.env.OBSIDIAN_TOOLBOX || path.join(homedir(), 'Documents/python/obsidian-toolbox'));
const synchronizer = path.join(source, 'scripts/build.cjs');

if (fs.existsSync(synchronizer)) {
  require(synchronizer).syncToolbox(project);
} else {
  const inventory = JSON.parse(fs.readFileSync(path.join(__dirname, 'toolbox.json'), 'utf8'));
  const destination = path.join(project, 'plugin/obsidian-toolbox');
  for (const [relative, expected] of Object.entries(inventory.files)) {
    const file = path.resolve(destination, relative);
    if (!file.startsWith(destination + path.sep)) throw new Error('Invalid Toolbox inventory path.');
    const actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (actual !== expected) throw new Error('Generated Toolbox source was edited: ' + relative);
  }
  console.log('Obsidian Toolbox: using the verified project copy.');
}
