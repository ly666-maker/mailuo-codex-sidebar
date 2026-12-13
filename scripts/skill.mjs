import { lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { disableAuto, enableAuto } from './auto.mjs';

const home = process.env.CODEX_HOME || join(homedir(), '.codex');
const target = resolve(home, 'skills', 'mailuo');
const source = new URL('../integration/mailuo/', import.meta.url);
const launcher = 'scripts/open.mjs';
const files = ['SKILL.md', 'agents/openai.yaml', launcher];
const folders = ['agents', 'scripts'];
const stat = path => lstatSync(path, { throwIfNoEntry: false });

function bundle() {
  const contents = new Map(files.map(name => [name, readFileSync(new URL(name, source), 'utf8')]));
  const template = contents.get(launcher);
  const marker = "'../../../scripts/open.mjs'";
  if (!template.includes(marker)) throw new Error('无法定位技能启动器的项目路径。');
  const entry = new URL('./open.mjs', import.meta.url);
  if (!stat(entry)?.isFile()) throw new Error('项目缺少 scripts/open.mjs。');
  contents.set(launcher, template.replace(marker, () => JSON.stringify(entry.href)));
  return contents;
}

function matches(contents) {
  // Refuse symlinks, unrelated directories and modified installations.
  for (const folder of ['', ...folders]) {
    const path = join(target, folder);
    if (!stat(path)?.isDirectory() || readdirSync(path).length !== (folder ? 1 : 3)) return false;
  }
  for (const [name, data] of contents) {
    const path = join(target, name);
    if (!stat(path)?.isFile() || readFileSync(path, 'utf8') !== data) return false;
  }
  return true;
}

async function main(args) {
  if (args.length && (args.length > 1 || !['--remove', '--manual'].includes(args[0]))) {
    throw new Error('用法为 node scripts/skill.mjs [--manual|--remove]');
  }
  const remove = args[0] === '--remove';
  const automatic = process.platform === 'win32' && args[0] !== '--manual';
  const existing = stat(target);
  const contents = existing || !remove ? bundle() : null;
  if (existing && !matches(contents)) throw new Error(`已有同名技能或文件已修改，保留原目录 ${target}`);
  if (remove) {
    if (automatic) await disableAuto();
    if (!existing) return console.log('脉络技能尚未安装。');
    for (const name of files) unlinkSync(join(target, name));
    for (const folder of folders) rmdirSync(join(target, folder));
    rmdirSync(target);
    return console.log('已移除脉络技能，项目文件保留。');
  }

  if (existing) {
    console.log(`脉络技能已安装于 ${target}`);
  } else {
    mkdirSync(resolve(target, '..'), { recursive: true });
    mkdirSync(target);
    for (const folder of folders) mkdirSync(join(target, folder));
    for (const [name, data] of contents) writeFileSync(join(target, name), data, { flag: 'wx' });
    console.log(`已安装脉络技能至 ${target}。可在新对话中输入 $mailuo。`);
  }
  if (automatic) await enableAuto();
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
