'use strict';
const vm = require('node:vm');
const fs = require('node:fs');

// One request via stdin. No parent environment, IPC channel or host objects
// in the realm. Never inspect/format an exception thrown by generated code.
let finish = () => process.exit(70);
try {
  const { source, factory } = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!vm.constants.DONT_CONTEXTIFY) process.exit(70);
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });
  finish = require('../dist/lock.node');

  const execute = vm.runInContext(`(() => {
    const root = globalThis;
    const keep = ['Object','Array','Math','Number','String','Boolean','JSON',
                  'Error','TypeError','RangeError','Infinity','NaN','undefined',
                  'isFinite','parseInt','parseFloat'];
    Object.setPrototypeOf(root, null);
    // The dev transpiler can insert __name calls inside a named function.
    const __name = f => f;
    const run = (${factory})();
    for (const name of Object.getOwnPropertyNames(root)) {
      if (!keep.includes(name)) delete root[name];
    }
    for (const name of keep) {
      const value = root[name];
      if (value?.prototype) Object.freeze(value.prototype);
      Object.freeze(value);
    }
    Object.freeze(root);
    return run;
  })()`, context);
  const sculpt = vm.compileFunction('"use strict";\n' + source, ['s'], { parsingContext: context });
  finish(execute(sculpt));
} catch {
  finish();
}
