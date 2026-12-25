// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2016 the V8 project authors. All rights reserved.
//   module-code/instn-iee-bndng-fun.js
//   module-code/instn-iee-bndng-fun_FIXTURE.js
//   module-code/instn-named-bndng-fun.js
import { B } from "./fixture.js";
import { f as f2 } from "./f.js";

export function f(): boolean {
  return B() === 77 && f2() === 23;
}
