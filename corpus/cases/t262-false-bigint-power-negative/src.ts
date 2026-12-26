// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7, test/language/expressions/exponentiation/bigint-negative-exponent-throws.js.
// Copyright (C) 2017 Robin Templeton. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f0(): bigint { return 1n ** -1n; }
export function f1(): bigint { return 0n ** -1n; }
export function f2(): bigint { return (-1n) ** -1n; }
export function f3(): bigint { return 1n ** -100000000000000000n; }
