// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   statements/if/S12.5_A12_T1.js
//   statements/if/S12.5_A12_T2.js
//   statements/if/S12.5_A12_T3.js
//   statements/if/S12.5_A12_T4.js
//   statements/if/S12.5_A1.1_T2.js
//   statements/if/S12.5_A1_T2.js
export function f(): boolean {
  let ok = true;
  // if/S12.5_A12_T1.js
  let n = 0n;
  if (true) if (false) ok = false; else {} else if (true) ok = false; else ok = false;
  if (true) if (true) n = n + 1n; else ok = false; else if (true) ok = false; else ok = false;
  if (false) if (true) ok = false; else ok = false; else if (true) n = n + 1n; else ok = false;
  if (false) if (true) ok = false; else ok = false; else if (false) ok = false; else n = n + 1n;
  // if/S12.5_A12_T2.js
  if (true) { if (false) { ok = false; } else {} } else { if (true) { ok = false; } else { ok = false; } }
  if (true) { if (true) { n = n + 1n; } else { ok = false; } } else { if (true) { ok = false; } else { ok = false; } }
  if (false) { if (true) { ok = false; } else { ok = false; } } else { if (true) { n = n + 1n; } else { ok = false; } }
  if (false) { if (true) { ok = false; } else { ok = false; } } else { if (false) { ok = false; } else { n = n + 1n; } }
  // if/S12.5_A12_T3.js
  if (true) if (false) ok = false; else {}
  if (true) if (true) n = n + 1n; else ok = false;
  if (false) if (true) ok = false; else ok = false;
  if (false) if (true) ok = false; else ok = false;
  // if/S12.5_A12_T4.js
  if (true) { if (false) { ok = false; } else {} }
  if (true) { if (true) { n = n + 1n; } else { ok = false; } }
  if (false) { if (true) { ok = false; } else { ok = false; } }
  if (false) { if (true) { ok = false; } else { ok = false; } }
  // if/S12.5_A1.1_T2.js, CHECK#2
  if (false) ok = false; else n = n + 1n;
  // if/S12.5_A1_T2.js, CHECK#2
  if (!(true)) ok = false; else n = n + 1n;
  return ok && n === 10n;
}
