// Adapted from Test262 3bdf15a6e251c469fea90cc613486b84272785a7, test/language/module-code/eval-export-dflt-expr-fn-named.js.
// Copyright (C) 2016 the V8 project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
import imported from "./default.js";

export function f(): number {
  return imported();
}
