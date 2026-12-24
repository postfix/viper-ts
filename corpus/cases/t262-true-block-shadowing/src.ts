// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2011 the V8 project authors. All rights reserved.
//   block-scope/shadowing/let-declarations-shadowing-parameter-name-let-const-and-var.js
//   block-scope/shadowing/const-declarations-shadowing-parameter-name-let-const-and-var-variables.js
//   block-scope/shadowing/lookup-in-and-through-block-contexts.js
export function f(): boolean {
  let ok = true;
  // shadowing/let-declarations-shadowing-parameter-name-let-const-and-var.js
  {
    let a = 1;
    let b = 1;
    const d = 1;
    {
      let a = 2;
      let b = 2;
      let d = 2;
      ok = ok && a === 2 && b === 2 && d === 2;
    }
    ok = ok && a === 1 && b === 1 && d === 1;
  }
  // shadowing/const-declarations-shadowing-parameter-name-let-const-and-var-variables.js
  {
    let b = 1;
    const d = 1;
    {
      const b = 2;
      const d = 2;
      ok = ok && b === 2 && d === 2;
    }
    ok = ok && b === 1 && d === 1;
  }
  // shadowing/lookup-in-and-through-block-contexts.js
  {
    const one = 1;
    let y = one + 2;
    const u = one + 4;
    {
      let z = one + 3;
      const v = one + 5;
      ok = ok && one === 1 && y === 3 && z === 4 && u === 5 && v === 6;
    }
  }
  return ok;
}
