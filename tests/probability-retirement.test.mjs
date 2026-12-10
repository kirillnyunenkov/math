import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const trainer = read('index.html');
const teacher = read('teacher.html');
const excerpt = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end));

function loadTrainer() {
  const context = vm.createContext({
    window: {},
    state: { 5: { 44: 'b', 50: 'g', 51: 'o' } },
    appEl: {},
    ensureAll: (_topics, ready) => ready(),
    scrollTop() {},
    renderVariant() {}
  });

  for (const file of ['config.js', 'img/bank19/t5/data.js', 'img/bank19/t5/sol.js']) {
    vm.runInContext(read(file), context);
  }
  vm.runInContext([
    'let variant;',
    excerpt(trainer, 'const taskCfg =', 'function syncCount('),
    excerpt(trainer, 'function taskState(', 'function nextUnsolved('),
    excerpt(trainer, 'function activeTasks(', 'function defaultBuilder('),
    'let builder;',
    excerpt(trainer, 'function shuffle(', 'function bumpBuilder('),
    excerpt(trainer, 'function buildVariant(', 'function finishVariant('),
    excerpt(teacher, 'const cfg={', 'const summaries={}')
  ].join('\n'), context);
  return context;
}

test('retired battery problem is left out of practice and progress counts', () => {
  const context = loadTrainer();
  const practice = vm.runInContext('({ reps: protoIds(5), progress: countTask(5) })', context);

  assert.deepEqual(Array.from(practice.reps), [1, 8, 20, 26, 32, 38, 44, 51]);
  assert.deepEqual({ ...practice.progress }, { g: 0, o: 1, b: 1 });
  assert.equal(vm.runInContext('cfg.reps(5).length', context), 8);
});

test('both variant modes exclude the retired problem even at maximum size', () => {
  const context = loadTrainer();
  for (const mode of ['exam', 'train']) {
    context.builderMode = mode;
    const items = vm.runInContext(`
      builder = { counts: { 5: maxForTask(5) }, mode: builderMode };
      buildVariant();
      variant.items;
    `, context);

    assert.equal(items.length, 8);
    assert.ok(items.every(item => item.n === 5 && item.id !== 50));
  }
});

test('historical attempts still resolve the retired problem and its original answer', () => {
  const context = loadTrainer();

  assert.equal(vm.runInContext('cfg.protoOf(5, 50)', context), 8);
  assert.equal(context.window.TASKDATA[5][49].art, '5.8');
  assert.equal(context.window.TASKDATA[5][49].a, '0,23');
  assert.match(context.window.SOLDATA[5][50], /0\{,\}23/);
  assert.equal(context.window.TASKDATA[5][50].art, '5.9');
});
