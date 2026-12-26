// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// test/built-ins/Infinity/S15.1.1.2_A1.js
// Copyright 2009 the Sputnik authors.  All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return (Infinity === 1 / 0);
}
