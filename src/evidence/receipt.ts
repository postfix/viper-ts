// The receipt (design "Receipt"). schemas/receipt.schema.json holds the rules for each part and the
// fields that link to each other; this file adds the rules that compare one list with another.
import { isDeepStrictEqual } from "node:util";
import { capabilitiesFit, capabilitiesOf, CAPABILITY_IDS, profileOf, RULE_IDS } from "../frontend/capabilities.ts";
import { fileListDigest, sha256 } from "../hash.ts";
import type { Parameter, ValueType } from "../frontend/subset.ts";
import { loadSchema, stableStringify } from "../json.ts";
import type { ToolchainUsed } from "../toolchain.ts";
import { arrayDomainsOverlap, arrayOf, domainType, type ArrayKind, elementTypeOf, isNullish, MAX_ARRAYS, MAX_RECORD_FIELDS, MAX_RECORD_PARAMETERS, type Value, stringOf, type Nullish } from "../values.ts";
import { checkInput, fromFile, heapText, isTooLarge, type FileInput, type HeapObject, type Input, type InputObject, elementDomainsOf, followsFrom } from "./input.ts";
import type { FalseClause, TraceReport } from "./trace.ts";

export type Status = "PROVED" | "VIOLATION" | "NOT_PROVED" | "INCONCLUSIVE" | "UNSUPPORTED" | "INPUT_ERROR" | "TOOL_ERROR";

export type ReasonCode =
  | "UNSUPPORTED_COMPILER_VERSION" | "UNSUPPORTED_COMPILER_OPTIONS" | "UNSUPPORTED_SYNTAX" | "UNSUPPORTED_TYPE"
  | "BUILTIN_MAY_CHANGE" | "CALL_MAY_BE_EARLY"
  | "MISSING_RETURN" | "INVALID_ARGUMENTS" | "INVALID_PROJECT" | "INVALID_CONTRACT" | "INVALID_WITNESS_FILE"
  | "TARGET_NOT_FOUND" | "TYPE_ERROR" | "VACUOUS_CONTRACT" | "PATH_NOT_ALLOWED" | "SOURCE_CHANGED"
  | "INPUT_TOO_LARGE" | "OUTPUT_EXISTS" | "RUNTIME_ERROR" | "POSTCONDITION_VIOLATED"
  | "CONTRACT_NOT_WELL_DEFINED" | "OBLIGATION_REJECTED" | "EFFECT_VIOLATED" | "TIMEOUT" | "OUT_OF_MEMORY"
  | "PRECONDITION_INHABITATION_UNKNOWN" | "INVALID_HOST_CONFIG" | "UNSUPPORTED_PLATFORM" | "INVALID_LOCK_FILE"
  | "TOOL_MISSING" | "TOOL_HASH_MISMATCH" | "COMPILER_FAILED" | "INTERNAL_ERROR" | "RUNNER_FAILED"
  | "RESULT_INCONSISTENT" | "EVIDENCE_WRITE_FAILED" | "CONFINEMENT_FAILED"
  // M4: loops and calls.
  | "MISSING_INVARIANT" | "UNSUPPORTED_CALL" | "INVALID_CALLEE" | "CALLEE_FAILED" | "CALLEE_NOT_PROVED"
  | "CALLEE_INCONCLUSIVE" | "INVARIANT_FALSE" | "CALL_PRECONDITION_FALSE" | "SOLVER_UNKNOWN" | "INDEX_NOT_IN_BOUNDS";

export type { Value };

// Version 2 is still read, and written only when reproduce repeats a version 2 bundle.
export const RECEIPT_VERSION = 4;
/** The versions that are still read, and that `reproduce` repeats in their own form. */
export type OlderVersion = 2 | 3;
export type ReceiptVersion = OlderVersion | typeof RECEIPT_VERSION;

export interface SourcePosition { file: string; startByte: number; endByte: number; startUtf16: number; endUtf16: number }
export interface ViperPosition { startLine: number; startColumn: number; endLine: number; endColumn: number }
export interface Diagnostic { message: string; span: SourcePosition | null }
export interface Clause { id: string; text: string }

// Why a field is absent, by its path (§8: "may be absent with a reason, never fake values").
export type Absent = Record<string, string>;

// R-CON-03: each assumption names where it is stated and who introduced it.
export interface Assumption { id: string; text: string; source: string; origin: "verifier" | "type-annotation" | "contract" }

// R-HEAP-01: the permission policy that every program uses (M3 design "Permissions and checks"). Version 2
// claims have none.
export const PERMISSION_POLICY = {
  id: "guarded-exclusive",
  locations: "one full permission for each actual location: the permission of each effect root of a field is assumed only when the root is none of the earlier roots of that field",
  readEffects: "a read effect also takes a full permission; a frame keeps its field",
  returned: "every permission is returned to the caller",
  ownershipTransfer: "none",
} as const;

export interface Claim {
  kind: "functional" | "safety-only";
  profile: "m1" | "m2" | "m3" | "m4" | "m5" | "m6";
  features: string[];
  inputDomain: Parameter[];
  // The declared or inferred result type. In every claim of version 4, and in none of an older one.
  result?: ClaimResult;
  assumptions: Assumption[];
  // R-CON-01: no call site is proved, so the claim holds only if callers outside keep the assumptions.
  conditionalOn: "external-callers";
  preconditions: Clause[];
  postconditions: Clause[];
  // Empty for m1 and m2.
  // With `elements`, an effect on the elements of an array, and `field` one of theirs; else `field` is there.
  effects: { id: string; root: string; elements?: true; field?: string; mode: "read" | "write" }[];
  // Only for a target that uses a module constant, in its body or a clause: by file and place.
  constants?: ClaimConstant[];
  // Only for a target with a loop.
  invariants?: ClaimInvariant[];
  // Only for a target with a call, in the order of the first call.
  callees?: ClaimCallee[];
  // In every claim of version 3.
  permissionPolicy?: typeof PERMISSION_POLICY;
  // The files that the searches for replaced built-ins and early calls read (project.ts), sorted by path.
  searchedFiles?: { path: string; sha256: string }[];
  // The packages that the program loads, where search.not-searched is assumed, and whether it loads anything in a
  // way that is not read.
  packages?: string[];
  packagesUnread?: boolean;
  // Where code of the searched files reads a property by a name that only the run knows, as `path:line`: every one.
  computedReads?: { places: string[] };
  // Where such code takes a built-in as a value: no place says where it is then used.
  takenBuiltins?: { name: string; place: string }[];
  // Where such code hands to other code what can run any code: `Function` or `Object` as a design type.
  handedBuiltins?: { name: string; place: string }[];
}

export interface ClaimResult { type: ValueType; nullable?: Nullish[] }

// A module constant of the claim: its name and place in the declaration, and its value in the form of a file.
export interface ClaimConstant { name: string; file: string; value: Value; span: SourcePosition }

export interface ClaimInvariant {
  id: string;
  loop: { startByte: number; endByte: number; startLine: number };
  sourceSha256: string;
  clauses: Clause[];
}

export interface ClaimCallee {
  file: string;
  symbol: string;
  // Its index in `targets`.
  target: number;
  // Of the canonical JSON of its inputDomain, preconditions, postconditions and effects.
  contractSha256: string;
}

export type ObligationKind =
  | "postcondition" | "frame" | "permission_return" | "read_effect" | "write_effect" | "source_division" | "contract_division" | "source_exponent" | "contract_exponent" | "narrowing"
  | "index_bounds" | "record_escape" | "contract_index" | "contract_read_effect" | "contract_range" | "element_frame" | "element_return" | "record_frame" | "record_return" | "translation_check"
  | "invariant_entry" | "invariant_kept" | "loop_permission_entry" | "loop_permission_kept" | "loop_frame_entry"
  | "loop_frame_kept" | "loop_index_entry" | "loop_index_kept" | "call_effect" | "call_requires" | "call_transfer"
  | "declared_type" | "declared_type_entry" | "declared_type_kept"
  // In version 3 only.
  | "well_formed" | "precondition_admission" | "closure_member" | "closure_callee";

export interface Access { operation: "read" | "write"; object: string; field: string }

// What the diagnostic of an obligation that Z3 gave up on ends with.
export const GAVE_UP_NOTE = "; Z3 gave up on it";

export interface Obligation {
  id: string;
  kind: ObligationKind;
  clauseId?: string;
  // Of a `call_` kind: the index in claim.callees, and the ID of the callee's clause or effect. call_transfer
  // has no ID.
  callee?: { index: number; id?: string };
  sourceSpan: SourcePosition;
  silverSpan: ViperPosition;
  state: "PROVED" | "REJECTED" | "UNKNOWN" | "NOT_RUN" | "UNSUPPORTED";
  // Why it is not proved. Left out for PROVED and NOT_RUN.
  diagnostic?: string;
  // Of an UNKNOWN obligation in version 3: Z3 gave up on every check of it that failed, so none says that it
  // can be false.
  gaveUp?: true;
  // Whether the source or a contract clause asks for it.
  origin: "source" | "contract";
  // Of the file that sourceSpan is in.
  sourceSha256: string;
  // For a later Viper program that names its nodes.
  nodeId?: string;
  absent?: Absent;
}

export interface Backend {
  selectedMembers: string[];
  observedMembers: string[];
  decision: "success" | "verification_failure" | "input_error" | "timeout" | "out_of_memory" | "internal_error";
  exitCode: number | null;
  elapsedMs: number;
  budget: number;
  logDigests: string[];
  options: string[];
}

export interface NonVacuity {
  method: "user" | "candidate" | "silicon" | "none";
  status: "witness_found" | "impossible" | "unknown";
  witness?: FileInput;
  // witnessDigest() of `witness`.
  witnessDigest?: string;
  limitReached: boolean;
}

export interface Replay {
  status: "not_needed" | "violation_found" | "no_violation_found" | "unavailable" | "failed";
  witness?: FileInput;
  witnessDigest?: string;
  // `heap` and `accesses` are there for a target with a record parameter.
  concreteOutcome?: ({ returned: Value } | { threw: { name: string; message: string } }) &
    { heap?: HeapObject[]; accesses?: Access[] };
  clauseId?: string | null;
  // The access that no effect allows. clauseId is then null.
  effect?: Access;
  // `files` has every other file of the work folder: in profile m4, and in m3 when modules are imported.
  executionIdentity?: { image: string; moduleSha256: string; harnessSha256: string; files?: WorkFile[]; addedExport?: string };
}

// `path` is the source file of an imported module.
export interface WorkFile { name: string; sha256: string; path?: string }

// What trace.ts found for a rejected proof. `state` is left out when its text is longer than 128 KiB.
export type ReceiptTrace = Omit<TraceReport, "first"> & { first?: Omit<FalseClause, "state"> & { state?: FalseClause["state"] } };

// Why a PROVED target is not a plain one. `clauseId` is that of a clause of its ensures; `callee` is the index in
// claim.callees whose mark the target has from there.
export interface Caveat {
  code: "MAY_NOT_END" | "PROVES_FALSE" | "PROVES_FALSE_UNCHECKED" | "CLAUSE_ALWAYS_TRUE" | "CLAUSE_UNCHECKED" | "COMPUTED_READS_ASSUMED" | "BUILTIN_TAKEN_ASSUMED" | "BUILTIN_HANDED_ASSUMED";
  clauseId?: string;
  callee?: number;
  // Of COMPUTED_READS_ASSUMED: at how many places a property is read by a name that only the run knows. Of
  // BUILTIN_TAKEN_ASSUMED and BUILTIN_HANDED_ASSUMED: at how many places a built-in is taken as a value or handed over.
  places?: number;
  // Of these two: what is assumed, with each place.
  entries?: string[];
  span: SourcePosition;
}

// An input that meets requires, and a result, with the objects after the call where the clause needs a change, for
// which a clause of ensures is false.
export interface ClauseWitness { input: FileInput; result: Value; final?: HeapObject[] }
export interface ClauseAnswer { clauseId: string; answer: "empty" | "meaningful" | "unknown"; witness?: ClauseWitness }

// `unavailable` says why there is no input, and is there when `inputs` is empty.
export interface CandidateInputs {
  execution: "not_run";
  inputs: FileInput[];
  unavailable?: "NOT_SEARCHED" | "NO_COUNTEREXAMPLE" | "VALUE_NOT_READ" | "PRECONDITION_NOT_MET" | "NOT_CHECKED" | "TOO_LARGE";
}
export const MAX_CANDIDATES = 4;

export interface TargetResult {
  target: {
    relativePath: string;
    symbol: string;
    sourceSha256?: string;
    utf16Span?: { start: number; end: number };
    byteSpan?: { start: number; end: number };
  };
  status: Status;
  reasonCode: ReasonCode | null;
  diagnostics: Diagnostic[];
  claim?: Claim;
  obligations: Obligation[];
  backend?: Backend;
  nonVacuity?: NonVacuity;
  replay?: Replay;
  // Failing inputs of Silicon that meet `requires`, when no result of a run of them is known. They show no
  // violation: nothing is known to have run them.
  candidateInputs?: CandidateInputs;
  // Only for a PROVED target that has one.
  caveats?: Caveat[];
  // Of a PROVED target with ensures, one for each clause in their order.
  clauseAnswers?: ClauseAnswer[];
  // Only for a target with a loop or a call whose trace ran.
  trace?: ReceiptTrace;
  absent?: Absent;
}

export interface Artifact {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  mediaType: "application/json" | "text/plain";
}

export type Toolchain = Omit<ToolchainUsed, "schemaVersion">;

export interface Receipt {
  schemaVersion: ReceiptVersion;
  requestId: string;
  status: Status;
  reasonCode: ReasonCode | null;
  diagnostics: Diagnostic[];
  scope: "run" | "targets";
  inputs: {
    snapshotDigest?: string;
    contractDigest?: string;
    effectiveConfigDigest?: string;
    dependencyDigests?: { path: string; sha256: string }[];
    projectPath?: string;
    projectFile?: string;
    // R-SEC-02: the roots outside the project that the host approved. None can be approved yet.
    externalRoots?: string[];
  };
  // R-SEC-03. No run makes this report yet.
  confinement?: { mode: "confined" | "unconfined"; mechanism: string };
  absent?: Absent;
  options: { timeoutMs: number };
  toolchain: Toolchain;
  artifacts: Artifact[];
  targets: TargetResult[];
}

const EXIT_CODES: Record<Status, 0 | 1 | 2 | 3> = {
  PROVED: 0, VIOLATION: 1, NOT_PROVED: 1, UNSUPPORTED: 2, INCONCLUSIVE: 2, INPUT_ERROR: 2, TOOL_ERROR: 3,
};

export function exitCode(status: Status): 0 | 1 | 2 | 3 {
  return EXIT_CODES[status];
}

// The canonical form of a witness: its JSON with sorted keys and no spaces, in UTF-8.
export const witnessDigest = (witness: FileInput) => sha256(Buffer.from(stableStringify(witness)));

// The content of targets/<n>/obligations.json.
export const obligationsFile = (obligations: Obligation[], version: ReceiptVersion = RECEIPT_VERSION) =>
  Buffer.from(`${JSON.stringify({ schemaVersion: version, obligations }, null, 2)}\n`);

export const ASSUMPTIONS: readonly Assumption[] = [
  ["typed-callers", "every caller passes values of the declared parameter types"],
  ["termination-not-proved", "the function is not proved to end"],
  ["resource-limits-not-modeled", "running out of memory and the size limit of bigint in Node are not modeled"],
  ["trusted-tools", "the Viper-TS translator and rules, with the conversion of number literals and the meaning of semantics/number.vpr, Z3's floating-point theory, Node's number arithmetic, the runner, TypeScript, Node, Java, Silicon, Silver, Z3 and, for replay, the container program are correct"],
].map(([id, text]) => ({ id: id!, text: text!, source: "viper-ts", origin: "verifier" }));

// Added to trusted-tools for a target with a string.
const TRUSTED_STRINGS = "The same holds for the meaning of semantics/string.vpr and Z3's sequence theory. No string has more than 2^53 - 1 code units (ECMA-262), which a proof of a target with .length assumes of its inputs. A concatenation longer than the JavaScript engine allows throws RangeError, a resource failure that a proof does not cover";

// Stands for the elements of an array among the fields of a root. No field has this name.
const ELEMENTS = "[]";

// Added to trusted-tools for a target with an array (M6 design "Receipt and `reproduce`"), behind that of math.vpr.
const TRUSTED_TAGGED_ARRAYS = "Tagged array element contracts use the bounds-checked slot function in semantics/element-tagged.vpr.";
const TRUSTED_ARRAYS = "The same holds for the meaning of semantics/array.vpr, semantics/element.vpr and semantics/index.vpr, with the facts that relate array keys to numbers, and for the methods js_init_array_*, which give a new array its length and one permission for each element";

// Added to trusted-tools for a target with a quantifier, its own or in a callee, behind that of the arrays.
const TRUSTED_QUANTIFIERS = "The same holds for the meaning of semantics/quantifier.vpr and of forall and exists as the quantifier design states them";

// The texts of a target with a record parameter (M3 design "Assumptions"). A target without one keeps all
// its texts, because a stored receipt is compared with the texts of the running version.
const TYPED_RECORD_CALLERS = "for each parameter, every caller passes a value that inputDomain describes: a value of the listed type, or an object with the listed fields. Other fields of a declared record type are neither checked nor assumed, so two parameters count as possibly one object also when their types exclude it. The compiler does not check this for all callers";
const NO_INTERFERENCE: Assumption = {
  id: "no-interference", text: "no other code changes the records, their property descriptors or their prototypes during the call",
  source: "viper-ts", origin: "verifier",
};

// The diagnostic of what the search for an input left untried. Its form is written here only: reproduce does not
// compare it when it finds the recorded witness again, because it tries that one first.
const SEARCH_NOTE = "The search for an input: ";
export const searchNote = (problem: string): Diagnostic => ({ message: `${SEARCH_NOTE}${problem}`, span: null });
export const isSearchNote = ({ message, span }: Diagnostic) => span === null && message.startsWith(SEARCH_NOTE);

// The diagnostic of what was left out of the saved files of a target, so that the bundle stays within its limit.
// reproduce does not compare it: what fits depends on what the proofs and replays of one run gave.
const LEFT_OUT_NOTE = "Saved files: ";
export const leftOutNote = (what: string): Diagnostic =>
  ({ message: `${LEFT_OUT_NOTE}${what}, because the bundle would be over its limit`, span: null });
export const isLeftOutNote = ({ message, span }: Diagnostic) => span === null && message.startsWith(LEFT_OUT_NOTE);

// One key for a list of names, which can hold any character.
const key = (...names: string[]) => JSON.stringify(names);

// A receipt can come from another person and be as long as a file of a bundle, and it is checked without a turn
// of the event loop. So no check walks one of its lists once for each entry of another one.
function parameterAssumptions(
  file: string, parameter: Claim["inputDomain"][number], i: number, written: ReadonlySet<string>,
): Assumption[] {
  const { name, type } = parameter;
  const annotated = (id: string, text: string): Assumption => ({ id, text, source: file, origin: "type-annotation" });
  const one = (literals?: readonly string[]) =>
    (literals ? `, one of ${literals.map((text) => JSON.stringify(stringOf(text))).join(", ")}` : "");
  if (parameter.type === "array") {
    const length = parameter.length === undefined ? "" : ` with the length ${parameter.length}`;
    return [
      annotated(`domain[${i}]`, `${name} is an ordinary array${length}: not a proxy, a typed array or an instance of a subclass of Array. It may be the same object as another parameter`),
      annotated(`domain[${i}].elements`, `every index below ${name}.length is an own data property of ${name} with a value of type ${parameter.element}${one(parameter.literals)}${(parameter.nullable ?? []).map((value) => `, or ${value}`).join("")}; ${name} has no holes among them`),
      ...(parameter.element !== "record" ? [] : [
        annotated(`domain[${i}].records`, `the elements of ${name} are ordinary record objects. An object can appear in multiple slots or as another argument`),
        ...parameter.fields.flatMap((field): Assumption[] => {
          const path = `${name}[].${field.name}`;
          return [
            annotated(`domain[${i}].elements.${field.name}`, `${path} is an own data property that holds a value of type ${field.type}${one(field.literals)}${(field.nullable ?? []).map((nullish) => `, or ${nullish}`).join("")}`),
            ...(written.has(key(name, ELEMENTS, field.name))
              ? [{ id: `domain[${i}].elements.${field.name}.writable`, text: `${path} is writable`, source: "contracts.json", origin: "contract" as const }] : []),
          ];
        }),
      ]),
      ...(written.has(key(name, ELEMENTS))
        ? [{ id: `domain[${i}].elements.writable`, text: `the elements of ${name} are writable`, source: "contracts.json", origin: "contract" as const }] : []),
    ];
  }
  if (parameter.type !== "record") {
    const also = (parameter.nullable ?? []).map((nullish) => `, or ${nullish}`).join("");
    return [annotated(`domain[${i}]`, `${name} is a value of type ${type}${one(parameter.literals)}${also}`)];
  }
  return [
    annotated(`domain[${i}]`, `${name} is an ordinary object: not null, an array, a function, a proxy or another exotic object. It may be the same object as another parameter`),
    ...parameter.fields.flatMap((field): Assumption[] => {
      const path = `${name}.${field.name}`;
      return [
        annotated(`domain[${i}].${field.name}`, `${path} is an own data property that holds a value of type ${field.type}${one(field.literals)}${(field.nullable ?? []).map((nullish) => `, or ${nullish}`).join("")}, not a getter and not inherited`),
        ...(written.has(key(name, field.name))
          ? [{ id: `domain[${i}].${field.name}.writable`, text: `${path} is writable`, source: "contracts.json", origin: "contract" as const }]
          : []),
      ];
    }),
  ];
}

// What the closure of a target, the target with the functions that it calls, adds to its assumptions
// (M4 design "Assumptions"). `loops` names each loop by file and line, and `more` counts those not named.
// Design "A changed Math": what the search of the project leaves open.
const INTRINSIC_MATH = "`Math` and the functions that the target takes from it are those of ECMAScript whenever the target runs. If other code replaces one of them, the proof does not hold. The TypeScript and JavaScript source files that the compiler loads for the project, and every other such file of the project folder, without those in `node_modules`, were searched for uses of `Math` and of the global object by name or by type. Not searched: packages, values of type `any` or `unknown`, the global object where its type does not say so, such as `this` in a function or the target of an event, and the program that loads the project.";
// The same for `Number`, whose constructor can be reached without its name.
const INTRINSIC_NUMBER = INTRINSIC_MATH.replaceAll("`Math`", "`Number`")
  .replace("values of type `any` or `unknown`", "values of type `any` or `unknown`, through which the constructor can be reached, a property read by a computed key");
const INTRINSIC_OBJECT = INTRINSIC_NUMBER.replaceAll("`Number`", "`Object`");
const TRUSTED_BUILTINS = "The same holds for the meaning of semantics/builtins.vpr";
// Added to trusted-tools for such a target.
const TRUSTED_MATH = "The same holds for the meaning of semantics/math.vpr";
// Added for a target with a bitwise operator or a shift on numbers.
const TRUSTED_BITS = "The same holds for the meaning of semantics/bits.vpr, Z3's bit-vector theory and its fp.to_ieee_bv";
// Added for a target with `%` on numbers: the one function without a body.
const TRUSTED_REMAINDER = "The same holds for the postconditions of js_num_rem in semantics/remainder.vpr, which the proof takes as given and does not prove, and for Z3's bvurem and its fp.to_ieee_bv";
const BIT_FEATURES: ReadonlySet<string> = new Set(["scalar.number-bits", "scalar.number-shift"]);

export interface Closure {
  loops: readonly string[]; more?: number; imports: boolean; constants?: boolean; called?: boolean; math?: boolean;
  bits?: boolean; remainder?: boolean; number?: boolean; object?: boolean; quantifiers?: boolean; recordArrays?: boolean;
  replaced?: boolean;
}
const MAX_LOOPS_NAMED = 100;

export interface ClosureMember { file: string; symbol: string; claim?: Pick<Claim, "constants" | "invariants" | "callees" | "searchedFiles"> & { features?: readonly string[] } | undefined }

// The closure of target `index`, the target first and then its callees in the order of their first call, each
// once. A receipt that has not passed its checks can name anything, and a cycle.
export function closureOf(index: number, member: (index: number) => ClosureMember | undefined): Closure {
  const loops: string[] = [];
  let more = 0;
  let imports = false;
  let math: boolean = false;
  let number: boolean = false;
  let object: boolean = false;
  let constants: boolean = false;
  let called: boolean = false;
  let bits: boolean = false;
  let remainder: boolean = false;
  let quantifiers: boolean = false;
  let recordArrays: boolean = false;
  const seen = new Set<number>();
  const own = member(index)?.file;
  const walk = (at: number) => {
    if (seen.has(at)) return;
    seen.add(at);
    const found = member(at);
    if (!found) return;
    // A constant has its value once its file has run, also a file of the target: a replaced file or a loader
    // could call the function before that.
    constants ||= found.claim?.constants !== undefined;
    // A function value that is called is read like a constant (functions design "When the value exists"). The
    // feature also stands for a callee that is a default export, which only makes the text more careful. A callee
    // that has the feature counts too, so that a caller cannot leave the rule out.
    called ||= (at !== index || (found.claim?.callees?.length ?? 0) > 0) && found.claim?.features?.includes("function-value") === true;
    imports ||= found.file !== own || constants || called;
    // One pass: a receipt that has not passed its checks can list any number of features.
    for (const feature of found.claim?.features ?? []) {
      math ||= feature === "scalar.math";
      bits ||= BIT_FEATURES.has(feature);
      remainder ||= feature === "scalar.number-remainder";
      number ||= feature.startsWith("number-");
      object ||= feature.startsWith("object-is-");
      quantifiers ||= feature === "contract.quantifier";
      recordArrays ||= feature === "heap.array.record";
    }
    const invariants = found.claim?.invariants ?? [];
    const named = invariants.slice(0, MAX_LOOPS_NAMED - loops.length);
    for (const { loop } of named) loops.push(`${found.file}:${loop.startLine} in ${found.symbol}`);
    more += invariants.length - named.length;
    for (const { target } of found.claim?.callees ?? []) walk(target);
  };
  walk(index);
  // Whether the project was searched for what would replace an import of the target.
  const replaced = imports && member(index)?.claim?.searchedFiles !== undefined;
  return { loops, more, imports, ...(replaced ? { replaced } : {}), ...(constants ? { constants } : {}), ...(called ? { called } : {}), ...(math ? { math } : {}),
    ...(bits ? { bits } : {}), ...(remainder ? { remainder } : {}), ...(number ? { number } : {}), ...(object ? { object } : {}),
    ...(quantifiers ? { quantifiers } : {}), ...(recordArrays ? { recordArrays } : {}) };
}

// The contract of a function, as the claim of a caller links it.
export const contractDigestOf = ({ inputDomain, preconditions, postconditions, effects, constants }: Claim) =>
  sha256(Buffer.from(stableStringify({ inputDomain, preconditions, postconditions, effects, ...(constants && { constants }) })));


// The places of the searches of one claim, as the claim holds them: in the order of their paths and lines. A search
// writes a place where a built-in is taken as a value as `path:line*name`, and one where it is handed over as a
// design type as `path:line!name`.
export function computedReadsOf(found: ReadonlySet<string>): Pick<Claim, "computedReads" | "takenBuiltins" | "handedBuiltins"> {
  const split = (place: string) => [place.slice(0, place.lastIndexOf(":")), Number(place.slice(place.lastIndexOf(":") + 1))] as const;
  const order = (a: string, b: string) => {
    const [[one, line], [other, next]] = [split(a), split(b)];
    return one === other ? line - next : one < other ? -1 : 1;
  };
  const places = [...found].filter((one) => !/[*!]/.test(one)).sort(order);
  // A path can hold either mark, so it is the one before the name, after the line.
  const named = (mark: "*" | "!") => [...found].flatMap((one) => {
    const [, place, name] = new RegExp(`^(.*:\\d+)\\${mark}([\\w.]+)$`).exec(one) ?? [];
    return place === undefined ? [] : [{ name: name!, place }];
  }).sort((a, b) => order(a.place, b.place) || (a.name < b.name ? -1 : 1));
  const takenBuiltins = named("*");
  const handedBuiltins = named("!");
  return { ...(places.length > 0 && { computedReads: { places } }), ...(takenBuiltins.length > 0 && { takenBuiltins }),
    ...(handedBuiltins.length > 0 && { handedBuiltins }) };
}

// The entries that stand beside the printed result; the receipt has every one. Of taken built-ins and design types.
const MAX_TAKEN_PRINTED = 16;
export function printedMark(found: NonNullable<Claim["takenBuiltins"]>, text: (one: NonNullable<Claim["takenBuiltins"]>[number]) => string): { places: number; entries: string[] } {
  const rest = found.length - MAX_TAKEN_PRINTED;
  return { places: found.length, entries: [...found.slice(0, MAX_TAKEN_PRINTED).map(text),
    ...(rest > 0 ? [`and ${rest} more such places: the receipt names every one`] : [])] };
}

// What a taken built-in is said to be, in the receipt and beside the printed result.
export const takenText = ({ name, place }: NonNullable<Claim["takenBuiltins"]>[number]) =>
  `${name} is taken as a value here: every use of it, also in other files, is assumed not to hand out code that changes the proved function: ${place}`;

export const handedText = ({ name, place }: NonNullable<Claim["handedBuiltins"]>[number]) =>
  `${name} is handed to other code here, which could run any code, and is assumed not to: ${place}`;

// The line that is printed beside a proof of a program that uses packages.
export function packagesLine(packages: readonly string[], unread: boolean): string {
  const count = Math.max(packages.length, 1);
  const counted = `${count} ${count === 1 ? "package" : "packages"} in node_modules`;
  const trusted = "what they do, and what they hand to the program, is assumed to leave the built-ins and this module alone";
  if (!unread) return `search.not-searched, ${counted}: ${trusted}`;
  // A load that is not read can be of any package, so the number is the least one.
  const named = packages.length > 0 ? `${packages.join(", ")} and ` : "";
  return `search.not-searched, at least ${counted} (${named}at least one that is loaded in a way that is not read): ${trusted}`;
}

function computedReadAssumptions({ computedReads, takenBuiltins, handedBuiltins }: ReturnType<typeof computedReadsOf>): Assumption[] {
  const entry = (id: string, text: string): Assumption => ({ id, text, source: "viper-ts", origin: "verifier" });
  return [
    ...(computedReads?.places ?? []).map((where) => entry("outside-computed-reads",
      `a property read by a run-time name does not hand out code that changes the proved function: ${where}`)),
    ...(takenBuiltins ?? []).map((taken) => entry("outside-taken-builtins", takenText(taken))),
    ...(handedBuiltins ?? []).map((handed) => entry("outside-handed-builtins", handedText(handed))),
  ];
}

function closureAssumptions({ loops, more = 0, imports, constants, called, math, number, object, replaced }: Closure): Assumption[] {
  const found: Assumption[] = [];
  const own = (id: string, text: string) => found.push({ id, text, source: "viper-ts", origin: "verifier" });
  if (loops.length > 0) {
    const others = more + Math.max(0, loops.length - MAX_LOOPS_NAMED);
    own("loops-may-not-end", `these loops are not proved to end, and the claim says nothing about a call that does not: ${
      loops.slice(0, MAX_LOOPS_NAMED).join(", ")}${others > 0 ? ` and ${others} more` : ""}`);
  }
  if (imports) {
    // What the search for an early call leaves out (frontend/project.ts).
    const early = ". Packages and files outside the project are not searched for a call of the function: one of them could " +
      `call it before ${called ? "the file of the constant or of the called function" : "the constant's file"} has run`;
    own("module-resolution", "at run time each import leads to the JavaScript that the compiler writes for the file that it found, " +
      `and nothing changes how modules are loaded${constants || called ? early : ""}`);
    own("external-code-leaves-exports", "the files at run time are the files read, and no code outside them, such as a package " +
      "or the program that loads the project, replaces an export of a CommonJS module that the target takes something from");
  }
  if (math || number || object || constants || called || replaced) {
    own("search.not-searched", "the files in searchedFiles are those that were read. Not searched: folders named node_modules " +
      "and .git, files outside the project folder, links, declaration files, " +
      "files of other kinds (such as .html), and code that the program loading the project brings in. No command line flag and no " +
      "NODE_OPTIONS loads or changes code before the program runs. Packages in node_modules are not searched; what they do, " +
      "and what they hand to the program, such as a function that loads or runs code, is assumed to leave the built-ins " +
      "and this module alone");
    own("declared-types", "at run time every value has its declared type, where nothing one step from it in the searched files " +
      "shows otherwise: the parameters of the target, and every value that becomes a computed key or is read from an object. " +
      "A cast, any or unknown further away, and a caller outside the searched files, can give another value");
  }
  if (math) own("intrinsic.math", INTRINSIC_MATH);
  if (number) own("intrinsic.number", INTRINSIC_NUMBER);
  if (object) own("intrinsic.object", INTRINSIC_OBJECT);
  return found;
}

// Everything that the claim of a target takes for granted.
export function assumptionsOf(
  file: string, domain: Claim["inputDomain"], preconditions: Clause[], effects: Claim["effects"] = [],
  closure: Closure = { loops: [], imports: false }, strings = false, arrays = false, taggedArrays = false,
  reads: ReturnType<typeof computedReadsOf> = {},
): Assumption[] {
  const records = domain.some((parameter) => parameter.type === "record" ||
    (parameter.type === "array" && parameter.element === "record"));
  const written = new Set(effects.flatMap(({ root, field, elements, mode }) =>
    mode === "write" ? [key(root, ...(elements ? [ELEMENTS] : []), ...(field === undefined ? [] : [field]))] : []));
  const trusted = [
    ...(strings ? [TRUSTED_STRINGS] : []),
    ...(closure.math || arrays ? [TRUSTED_MATH] : []),
    ...(closure.bits ? [TRUSTED_BITS] : []),
    ...(closure.remainder ? [TRUSTED_REMAINDER] : []),
  ];
  if (closure.number || closure.object) trusted.push(TRUSTED_BUILTINS);
  if (arrays) trusted.push(TRUSTED_ARRAYS);
  if (taggedArrays) trusted.push(TRUSTED_TAGGED_ARRAYS);
  if (closure.recordArrays) trusted.push("Record-array permissions and frames use the objects held by the arrays at entry");
  // Keep the quantified semantics after the array assumptions, as the Silver prelude depends on both.
  if (closure.quantifiers) trusted.push(TRUSTED_QUANTIFIERS);
  // What no other code may change, beside the records.
  const interference = arrays
    ? { ...NO_INTERFERENCE, text: `no other code changes the ${records ? "records or arrays" : "arrays"}, their property descriptors or their prototypes during the call` }
    : NO_INTERFERENCE;
  return [
    ...ASSUMPTIONS.map((assumption) =>
      (records && assumption.id === "typed-callers" ? { ...assumption, text: TYPED_RECORD_CALLERS }
        : trusted.length > 0 && assumption.id === "trusted-tools" ? { ...assumption, text: [assumption.text, ...trusted].join(". ") }
          : assumption)),
    ...domain.flatMap((parameter, i) => parameterAssumptions(file, parameter, i, written)),
    ...preconditions.map(({ id, text }): Assumption =>
      ({ id, text: `every caller satisfies: ${text}`, source: "contracts.json", origin: "contract" })),
    ...closureAssumptions(closure),
    ...computedReadAssumptions(reads),
    ...(records || arrays ? [interference] : []),
  ];
}

type Reason<T> = (value: T) => string;
type Explained = Omit<Receipt, "artifacts">;

// For each field that can be absent, why it is. These are the fields of §8 and those that a later part fills.
const OBLIGATION_FIELDS: Record<string, Reason<Obligation>> = {
  clauseId: () => "not from a contract clause",
  diagnostic: ({ state }) => `nothing to report: the obligation is ${state}`,
  nodeId: () => "the Viper program carries no node IDs yet",
};

// With scope run, the status and reason of each target are those of the run. Its own are gone, so nothing is
// said about how it ended: a program can have been written and a proof can have run.
const hidden = (reasonCode: ReasonCode | null) =>
  `not recorded: the run ended with ${reasonCode}, which replaces the target's own result`;
type TargetReason = (target: TargetResult, scope: Receipt["scope"]) => string;
const ownReason = (text: (reasonCode: ReasonCode | null) => string): TargetReason =>
  ({ reasonCode }, scope) => (scope === "run" ? hidden(reasonCode) : text(reasonCode));
const notLocated = ownReason((code) => `the function was not located: ${code}`);
const noProgram = ownReason((code) => `no Viper program was written: the target ended with ${code} before one`);
const noProof = ownReason((code) => `no main proof ran: the target ended with ${code} before it`);
const noViolation: Reason<TargetResult> = ({ replay }) => `no violation to report: replay is ${replay!.status}`;

const TARGET_FIELDS: Record<string, TargetReason> = {
  "target.sourceSha256": notLocated,
  "target.utf16Span": notLocated,
  "target.byteSpan": notLocated,
  claim: noProgram,
  nonVacuity: noProgram,
  backend: noProof,
  replay: noProof,
  "nonVacuity.witnessDigest": ({ nonVacuity }) => `no input is known: nonVacuity is ${nonVacuity!.status}`,
  "nonVacuity.witness": ({ nonVacuity }) => `no input is known: nonVacuity is ${nonVacuity!.status}`,
  "replay.witness": noViolation,
  "replay.clauseId": noViolation,
  "replay.witnessDigest": noViolation,
  "replay.concreteOutcome": noViolation,
  "replay.executionIdentity": ({ replay }) => `no execution to identify: replay is ${replay!.status}${
    replay!.status === "failed" ? ", and it is not confirmed that a container started" : ""}`,
};

const notRecorded: Reason<Explained> = ({ reasonCode }) => `not recorded: the run ended with ${reasonCode} first`;
// A tool that was reached and is wrong is left out too.
const notAccepted: Reason<Explained> = ({ reasonCode }) =>
  `not recorded: it is missing, does not match the lock file, or was not reached before the run ended with ${reasonCode}`;
const RUN_FIELDS: Record<string, Reason<Explained>> = {
  confinement: ({ schemaVersion }) => (schemaVersion === 2
    ? "no confinement report is made yet, and no confinement is claimed"
    : "the run ended before the compiler's confinement was decided"),
  ...Object.fromEntries(["snapshotDigest", "contractDigest", "effectiveConfigDigest", "dependencyDigests", "projectPath", "projectFile", "externalRoots"]
    .map((name) => [`inputs.${name}`, notRecorded])),
  ...Object.fromEntries(["parser", "compiler", "node", "jvm", "runner", "z3", "silicon", "silver", "replayImage", "semanticsDigest"]
    .map((name) => [`toolchain.${name}`, notAccepted])),
  "toolchain.containerEngine": () => "no container engine was recorded: none is configured, it did not answer, or the run ended first",
};

// The reasons for the fields that the value lacks. A field of an absent part needs none of its own.
function absentOf<T>(value: T, fields: Record<string, (value: T, scope: Receipt["scope"]) => string>, scope: Receipt["scope"] = "targets"): Absent {
  const found: Absent = {};
  for (const [path, reason] of Object.entries(fields)) {
    const keys = path.split(".");
    const last = keys.pop()!;
    const parent = keys.reduce<any>((part, key) => part?.[key], value);
    if (parent !== undefined && parent[last] === undefined) found[path] = reason(value, scope);
  }
  return found;
}

const withAbsent = <T extends object>(value: T, absent: Absent) => (Object.keys(absent).length > 0 ? { ...value, absent } : value);

export function explainObligation({ absent: _, ...obligation }: Obligation): Obligation {
  return withAbsent(obligation, absentOf<Obligation>(obligation, OBLIGATION_FIELDS));
}

function digested<T extends NonVacuity | Replay>({ witnessDigest: _, ...part }: T) {
  return (part.witness ? { ...part, witnessDigest: witnessDigest(part.witness) } : part) as T;
}

const traceLacks = ownReason((code) => (code === null ? "no trace ran: the proof succeeded" : `no trace ran: the target ended with ${code}`));

// A construct with a rule for each representation is used under any of their IDs (semantics/rules.json).
// One pass over the features, however many IDs the construct has.
const usesAny = ({ features }: Claim, ...bases: string[]) => {
  const ids = new Set(bases.flatMap((base) => [base, `${base}-boolean`, `${base}-number`, `${base}-record`, `${base}-string`, `${base}-tagged`]));
  return features.some((feature) => ids.has(feature));
};
const hasLoop = ({ features }: Claim) => features.includes("while") || features.includes("for");
const hasCall = (claim: Claim) => usesAny(claim, "call");
const hasStrings = (claim: Claim) => claim.features.includes("scalar.string");
// An array brings the profile m6, whatever else the target uses.
const hasArrays = (claim: Claim) => claim.features.includes("heap.array");
const hasLoopOrCall = (claim: Claim) => hasLoop(claim) || hasCall(claim) || claim.invariants !== undefined || claim.callees !== undefined;

export function explainTarget({ absent: _, ...given }: TargetResult, scope: Receipt["scope"] = "targets"): TargetResult {
  const target: TargetResult = {
    ...given,
    ...(given.obligations && { obligations: given.obligations.map(explainObligation) }),
    ...(given.nonVacuity && { nonVacuity: digested(given.nonVacuity) }),
    ...(given.replay && { replay: digested(given.replay) }),
  };
  const absent = absentOf(target, TARGET_FIELDS, scope);
  // Only a target with a record or array parameter says why replay.effect is missing: a stored receipt of
  // another target has no such entry, and validateReceipt compares `absent` exactly.
  const { claim, replay } = target;
  if (replay && !replay.effect && claim?.inputDomain.some(({ type }) => type === "record" || type === "array")) {
    absent["replay.effect"] = replay.status === "violation_found" ? "no undeclared access" : noViolation(target);
  }
  // Only a target with a loop or a call says why it lacks what only such a target has: a stored receipt of
  // another target has no such entry.
  if ((claim?.profile === "m4" || claim?.profile === "m5" || claim?.profile === "m6") && hasLoopOrCall(claim)) {
    if (!claim.invariants) absent["claim.invariants"] = "the function has no loop";
    if (!claim.callees) absent["claim.callees"] = "the function has no call";
    if (!target.trace) absent.trace = traceLacks(target, scope);
  }
  // An empty list is a result only when there is a Viper program.
  if (target.claim === undefined) absent.obligations = noProgram(target, scope);
  return withAbsent(target, absent);
}

// The receipt with its witness digests and with a reason for every field that it lacks. Both follow from the
// other fields, so validateReceipt accepts no other ones.
export function explained<R extends Explained>({ absent: _, ...given }: R): R {
  const receipt = { ...given, targets: given.targets.map((target) => explainTarget(target, given.scope)) };
  const absent = absentOf<Explained>(receipt, RUN_FIELDS);
  // With no entry there is no place for a reason of a target, claim, obligation or replay.
  if (receipt.targets.length === 0) absent.targets = `contracts.json gave no list of targets before the run ended with ${receipt.reasonCode}`;
  return withAbsent(receipt, absent) as R;
}

const schema = loadSchema("receipt", "toolchain-used");

// null when the receipt may be written or believed, otherwise the first problem.
export function validateReceipt(value: unknown): string | null {
  const problem = schema(value);
  if (problem !== null) return problem;
  const receipt = value as Receipt;
  // Built once: a lookup for each target must not walk the whole list again.
  const hashes = new Map(receipt.artifacts.map((artifact) => [artifact.relativePath, artifact.sha256]));
  // Once for each target, however many callers it has: a contract can be long.
  const digests = new Map<Claim, string>();
  const digestOf = (claim: Claim) => {
    let digest = digests.get(claim);
    if (digest === undefined) digests.set(claim, digest = contractDigestOf(claim));
    return digest;
  };
  return checkRun(receipt) ?? checkSpans(receipt.diagnostics) ?? checkArtifacts(receipt, hashes) ?? first(receipt.targets, (target, i) => {
    const found = checkVersion(target, receipt) ?? checkTarget(target, i, receipt, digestOf) ?? checkEvidence(target, i, receipt, hashes) ??
      checkAside(target);
    return found === null ? null : `targets/${i}: ${found}`;
  }) ?? checkCycles(receipt.targets) ??
    laterProblem(receipt) ??
    (isDeepStrictEqual(explained(receipt), receipt) ? null : "absent or a witnessDigest does not fit the fields that are there");
}

function first<T>(items: T[], check: (item: T, index: number) => string | null): string | null {
  for (const [index, item] of items.entries()) {
    const found = check(item, index);
    if (found !== null) return found;
  }
  return null;
}

// What the receipt says beside the proof has to fit the claim and the status.
function checkAside({ status, claim, replay, candidateInputs, caveats = [], clauseAnswers }: TargetResult): string | null {
  const ofClaim = ({ code, clauseId, callee }: Caveat) => status === "PROVED" && claim !== undefined &&
    (clauseId !== undefined) === code.startsWith("CLAUSE_") &&
    (clauseId === undefined || claim.postconditions.some(({ id }) => id === clauseId)) &&
    (callee === undefined || (clauseId === undefined && callee < (claim.callees?.length ?? 0)));
  if (!caveats.every(ofClaim)) return "a caveat that does not fit the target";
  // A proof that rests on such places says so, with the number of its claim.
  const read = status === "PROVED" && claim?.computedReads ? [claim.computedReads.places.length] : [];
  const marks = caveats.filter(({ code }) => code === "COMPUTED_READS_ASSUMED").map(({ places }) => places);
  if (!isDeepStrictEqual(marks, read)) return "the mark of the computed reads is not that of the claim";
  const said = (mark: Caveat["code"]) => caveats.filter(({ code }) => code === mark).map(({ places, entries }) => ({ places, entries }));
  const taken = status === "PROVED" && claim?.takenBuiltins ? [printedMark(claim.takenBuiltins, takenText)] : [];
  if (!isDeepStrictEqual(said("BUILTIN_TAKEN_ASSUMED"), taken)) return "the mark of the built-ins taken as values is not that of the claim";
  const handed = status === "PROVED" && claim?.handedBuiltins ? [printedMark(claim.handedBuiltins, handedText)] : [];
  if (!isDeepStrictEqual(said("BUILTIN_HANDED_ASSUMED"), handed)) return "the mark of the design types is not that of the claim";
  const answered = ({ clauseId, answer, witness }: ClauseAnswer, i: number) => clauseId === claim!.postconditions[i]!.id &&
    (answer === "meaningful") === (witness !== undefined) && (witness === undefined || checkInput(fromFile(witness.input), claim!.inputDomain) === null) &&
    // The mark of a clause and its answer say the same.
    answer === (caveats.find((one) => one.clauseId === clauseId)?.code === "CLAUSE_ALWAYS_TRUE" ? "empty"
      : caveats.some((one) => one.clauseId === clauseId) ? "unknown" : "meaningful");
  if (clauseAnswers && (status !== "PROVED" || clauseAnswers.length !== claim?.postconditions.length || !clauseAnswers.every(answered))) {
    return "a clause answer that does not fit the target";
  }
  if (candidateInputs === undefined) return null;
  const fits = claim !== undefined && status !== "PROVED" && status !== "VIOLATION" &&
    (candidateInputs.inputs.length === 0) === (candidateInputs.unavailable !== undefined) && candidateInputs.inputs.every((input) => checkInput(fromFile(input), claim.inputDomain) === null);
  return fits ? null : "candidate inputs that do not fit the target";
}

function checkVersion({ claim, obligations, reasonCode }: TargetResult, { schemaVersion }: Receipt): string | null {
  if (schemaVersion === 2 && reasonCode === "SOLVER_UNKNOWN") return "version 2 has no SOLVER_UNKNOWN";
  if (schemaVersion === 2 && obligations.some(({ gaveUp }) => gaveUp)) return "an obligation of version 2 has no gaveUp";
  if (claim !== undefined && (claim.permissionPolicy !== undefined) !== (schemaVersion !== 2)) {
    return "claim.permissionPolicy is there exactly in versions 3 and 4";
  }
  if (claim !== undefined && (claim.result !== undefined) !== (schemaVersion === 4)) return "claim.result is there exactly in version 4";
  return obligations.every((obligation) => (obligation.nodeId !== undefined) === (schemaVersion !== 2)) ? null
    : "an obligation has a nodeId exactly in versions 3 and 4";
}

// checkVersion looks at the fields of each target that only version 3 has. These are the rest. A version 2 bundle
// is repeated as version 2, which makes none of them, so nothing would check one.
function laterProblem({ schemaVersion, confinement, artifacts }: Receipt): string | null {
  if (schemaVersion !== 2) return null;
  if (confinement !== undefined) return "version 2 has no confinement report";
  const file = artifacts.find(({ relativePath }) => NEW_IN_3.test(relativePath));
  return file ? `a file that version 2 does not have: ${file.relativePath}` : null;
}

// Design "Exit codes": the run's status comes from the first target with the highest exit code,
// where 2 ranks above 1.
function checkRun(receipt: Receipt): string | null {
  // With these arguments no bundle is written, so there is no receipt.
  if (receipt.reasonCode === "INVALID_ARGUMENTS") return "INVALID_ARGUMENTS has no receipt";
  const same = (target: TargetResult) => target.status === receipt.status && target.reasonCode === receipt.reasonCode;
  if (receipt.scope === "run") {
    return receipt.targets.every(same) ? null : "a reason with scope run must be the status and reason of every target";
  }
  const worst = receipt.targets.reduce((a, b) => (exitCode(b.status) > exitCode(a.status) ? b : a));
  return same(worst) ? null : "the run's status and reason do not follow from the targets";
}

const backwards = (span: { start: number; end: number }) => span.end < span.start;
const reversed = (span: SourcePosition) => span.endByte < span.startByte || span.endUtf16 < span.startUtf16;

function checkSpans(diagnostics: Diagnostic[]): string | null {
  return diagnostics.some(({ span }) => span !== null && reversed(span)) ? "a span ends before it starts" : null;
}

// The files that a bundle may hold (design "Bundle"). Another one could make a statement that nobody checks.
const NAMED = /^((contracts|toolchain|witnesses|links|invocations)\.json|source\/[\s\S]*\.saved|targets\/(0|[1-9][0-9]*)\/((program|precondition)\.vpr|(map|resolved-contract|obligations|runner-result|precondition-result|probe-result|replay)\.json|(precondition-|probe-)?log\.txt|probe\.vpr))$/;
const NEW_IN_3 = /^(invocations\.json|targets\/[0-9]+\/((map|resolved-contract|probe-result)\.json|probe-log\.txt|probe\.vpr))$/;

function checkArtifacts(receipt: Receipt, hashes: Map<string, string>): string | null {
  if (hashes.size !== receipt.artifacts.length) return "an artifact is listed twice";
  const source: { path: string; sha256: string }[] = [];
  for (const { relativePath, sha256, mediaType } of receipt.artifacts) {
    if (relativePath === "receipt.json") return "receipt.json cannot list itself";
    if (!NAMED.test(relativePath)) return `a file that the design does not name: ${relativePath}`;
    if (mediaType !== (relativePath.endsWith(".json") ? "application/json" : "text/plain")) return `wrong media type: ${relativePath}`;
    const target = /^targets\/([0-9]+)\//.exec(relativePath);
    if (target !== null && Number(target[1]) >= receipt.targets.length) return `a file of no target: ${relativePath}`;
    if (relativePath.startsWith("source/")) {
      source.push({ path: relativePath.slice("source/".length, -".saved".length), sha256 });
    }
  }
  if (source.length > 0 && !hashes.has("links.json")) return "saved source without links.json";
  const { snapshotDigest, contractDigest } = receipt.inputs;
  if (snapshotDigest !== undefined && snapshotDigest !== fileListDigest(source)) return "snapshotDigest is not the hash of source/";
  const contract = hashes.get("contracts.json");
  if (contract !== undefined && contractDigest !== undefined && contract !== contractDigest) {
    return "contractDigest is not the hash of contracts.json";
  }
  return null;
}

// What a target says about files must match the files, and a PROVED target needs all that show it (R-EVD-01).
function checkEvidence(
  { target, status, claim, obligations, backend, nonVacuity }: TargetResult,
  index: number,
  { schemaVersion, inputs: { projectPath, projectFile } }: Receipt,
  hashes: Map<string, string>,
): string | null {
  const savedSource = (file: string) => hashes.get(`source/${projectPath === "." ? "" : `${projectPath}/`}${file}.saved`);
  const saved = savedSource(target.relativePath);
  if (saved !== undefined && target.sourceSha256 !== undefined && saved !== target.sourceSha256) {
    return "sourceSha256 is not the hash of the saved source";
  }
  // The saved list and the receipt's are one, so no obligation can be left out of the receipt alone.
  const list = hashes.get(`targets/${index}/obligations.json`);
  if (claim !== undefined && list !== undefined && list !== sha256(obligationsFile(obligations, schemaVersion))) {
    return "obligations.json is not the list of obligations";
  }
  const log = hashes.get(`targets/${index}/log.txt`);
  if (backend !== undefined && log !== undefined && !backend.logDigests.includes(log)) return "logDigests lacks the hash of log.txt";
  if (status !== "PROVED") return null;
  if (saved === undefined) return "PROVED without the saved source of the target";
  if (savedSource(projectFile!) === undefined) return "PROVED without the saved project file";
  const own = (names: string[]) => names.map((name) => `targets/${index}/${name}`);
  const needed = ["contracts.json", "toolchain.json", ...own(["program.vpr", "obligations.json", "log.txt", "runner-result.json", ...(schemaVersion === 2 ? [] : ["map.json", "resolved-contract.json"])])];
  if (nonVacuity!.method === "user") needed.push("witnesses.json");
  if (nonVacuity!.method === "silicon") needed.push(...own(["precondition.vpr", "precondition-result.json", "precondition-log.txt"]));
  const missing = needed.find((path) => !hashes.has(path));
  return missing === undefined ? null : `PROVED without the artifact ${missing}`;
}

export const KINDS: readonly ObligationKind[] = [
  "postcondition", "frame", "permission_return", "read_effect", "write_effect", "source_division", "contract_division", "source_exponent", "contract_exponent", "narrowing", "index_bounds", "record_escape", "contract_index", "contract_read_effect", "contract_range",
  "invariant_entry", "invariant_kept", "loop_permission_entry", "loop_permission_kept", "loop_frame_entry",
  "loop_frame_kept", "loop_index_entry", "loop_index_kept", "call_effect", "call_requires", "call_transfer", "declared_type", "declared_type_entry",
  "declared_type_kept", "element_frame", "element_return", "record_frame", "record_return", "translation_check",
  "well_formed", "precondition_admission", "closure_member", "closure_callee",
];
// What version 3 adds.
export const ADDED_KINDS: ReadonlySet<ObligationKind> = new Set(KINDS.slice(KINDS.indexOf("well_formed")));
// Admission is judged by the search for an input, and its failure is no rejection by Silicon.
const refutes = ({ kind, state }: Obligation) => state === "REJECTED" && kind !== "precondition_admission";

// Literal unions share the plain string field. A nullable value uses a distinct tag and payload.
const storageOf = (parameter: Extract<Parameter, { type: "array" }>) =>
  elementTypeOf(arrayOf(parameter.element, undefined, parameter.nullable));

/**
 * Whether the element_frame and element_return obligations can be those of the claim. A method has one
 * element_frame for each element type of its array parameters that it reaches, so at least for those with an
 * effect; and one element_return for a reached storage layout without an effect. Which types are
 * reached is in the body, also through literals and callees, so `decide` has the exact numbers.
 */
function elementLinesFit(obligations: readonly Pick<Obligation, "kind">[], claim: Claim): boolean {
  const { effects, inputDomain: domain } = claim;
  const places = new Map(domain.map((parameter) => [parameter.name, parameter] as const).reverse());
  const given = new Set(domain.flatMap((parameter) => (parameter.type === "array" ? [storageOf(parameter)] : [])));
  const named = new Set(effects.flatMap(({ root, elements }) => {
    const parameter = elements ? places.get(root) : undefined;
    return parameter?.type === "array" ? [storageOf(parameter)] : [];
  }));
  const count = (kind: ObligationKind) => obligations.filter((o) => o.kind === kind).length;
  const frames = count("element_frame");
  const returns = count("element_return");
  // The features are only read when there is something to allow.
  const storage = (claim.features.includes("heap.array.tagged") ? 8 : 4) + Number(claim.features.includes("heap.array.record"));
  return frames >= named.size && frames <= given.size && returns <= storage - named.size && (returns === 0 || hasArrays(claim));
}

/**
 * Whether there is one frame obligation for each effect with mode read, and one permission_return for each
 * effect on a field. Elements of one type share one set of locations, and so one permission_return, under the
 * first effect on elements of that type. Silicon cannot show that the line of one is missing, so this list is what shows it (design
 * "Returned permissions").
 */
export function effectObligationsFit(
  obligations: readonly Pick<Obligation, "kind" | "clauseId">[],
  effects: readonly Pick<Claim["effects"][number], "id" | "mode" | "root" | "elements" | "field">[], domain: Claim["inputDomain"],
  recordSets = false,
): boolean {
  const fits = (kind: ObligationKind, expected: typeof effects) => isDeepStrictEqual(
    obligations.filter((o) => o.kind === kind).map((o) => o.clauseId).sort(), expected.map(({ id }) => id).sort());
  const sets = new Set<string>();
  // The first parameter of a name is the one that an effect means.
  const places = new Map<string, Claim["inputDomain"][number]>();
  for (const parameter of domain) {
    const { name } = parameter;
    if (!places.has(name)) places.set(name, parameter);
  }
  const returned = effects.filter(({ root, elements }) => {
    if (!elements) return !recordSets;
    const parameter = places.get(root);
    const type = parameter?.type === "array" ? storageOf(parameter) : root;
    return !sets.has(type) && sets.add(type) !== undefined;
  });
  return fits("frame", effects.filter(({ elements, field, mode }) => (elements && field !== undefined) ||
    (mode === "read" && (!recordSets || elements)))) && fits("permission_return", returned);
}

// Whether two obligations of one kind are at one place in the Viper program. One error, and one line, would
// then stand for both, and nothing would show that the other one is checked.
export function sharedPosition(obligations: readonly Pick<Obligation, "kind" | "silverSpan">[]): boolean {
  const places = obligations.map(({ kind, silverSpan: { startLine, startColumn, endLine, endColumn } }) =>
    `${kind} ${startLine}:${startColumn}-${endLine}:${endColumn}`);
  return new Set(places).size !== places.length;
}

// The rules for how a target ended that are shorter here than in the schema.
function checkParts({ target, status, reasonCode, claim, obligations, backend, nonVacuity, replay }: TargetResult, scope: Receipt["scope"]): string | null {
  if (claim !== undefined && target.sourceSha256 === undefined) return "a Viper program without the function's position";
  if (reasonCode === "TARGET_NOT_FOUND" && target.sourceSha256 !== undefined) return "a position for a function that was not found";
  if (reasonCode === "VACUOUS_CONTRACT" && nonVacuity?.method !== "silicon") return "only Silicon shows that no input exists";
  // Without a main proof only the precondition program can have ended a target, and it runs without a witness.
  if ((claim !== undefined && backend === undefined && nonVacuity?.status === "witness_found") || (backend !== undefined && replay === undefined)) {
    return "a target that had not finished keeps only its target, status, reason and diagnostics";
  }
  const failed = obligations.some((obligation) => refutes(obligation) || obligation.gaveUp);
  if (status === "VIOLATION" && backend?.decision === "verification_failure" && !failed) {
    return "VIOLATION after a verification failure needs a rejected obligation, or one that Z3 gave up on";
  }
  // With scope run the status no longer says how the target ended.
  if (reasonCode === "SOLVER_UNKNOWN" && (obligations.some(refutes) || !obligations.some(({ gaveUp }) => gaveUp))) {
    return "SOLVER_UNKNOWN is for obligations that Z3 gave up on, without a rejected one";
  }
  const replayDue = backend?.decision === "timeout" || backend?.decision === "out_of_memory" || failed;
  if (scope === "targets" && status !== "TOOL_ERROR" && replayDue && replay?.status === "not_needed") {
    return "replay follows a rejected obligation, one that Z3 gave up on, a timeout and out of memory";
  }
  return null;
}

// null, or what is wrong with the effects of a claim: their numbers, their records and their fields.
function effectsProblem({ effects, inputDomain }: Claim): string | null {
  // The fields of each record parameter. The first parameter of a name is the one that an effect means.
  const parameters = new Map<string, Claim["inputDomain"][number]>();
  const fields = new Map<string, ReadonlySet<string>>();
  for (const parameter of inputDomain) {
    if (parameters.has(parameter.name)) continue;
    parameters.set(parameter.name, parameter);
    if (parameter.type === "record" || (parameter.type === "array" && parameter.element === "record")) {
      fields.set(parameter.name, new Set(parameter.fields.map(({ name }) => name)));
    }
  }
  const seen = new Set<string>();
  for (const [i, { id, root, field, elements }] of effects.entries()) {
    if (id !== `effects[${i}]`) return "the IDs of the effects are not in order";
    const parameter = parameters.get(root);
    if (elements) {
      if (parameter?.type !== "array") return `${id} of the effects names no elements of an array parameter`;
      if (field !== undefined && !fields.get(root)?.has(field)) return `${id} of the effects names no field of an array element`;
    } else if (parameter?.type !== "record" || field === undefined || !fields.get(root)?.has(field)) {
      return `${id} of the effects names no field of a record parameter`;
    }
    const pair = key(root, ...(elements ? [ELEMENTS] : []), ...(field === undefined ? [] : [field]));
    if (seen.has(pair)) return `${id} of the effects repeats a root and field`;
    seen.add(pair);
  }
  return null;
}

// Design "Inputs": the types and field names of the records, and the profile that has records.
function domainProblem({ profile, inputDomain }: Claim): string | null {
  if (profile !== "m6" && inputDomain.some(({ type }) => type === "array")) return "a target with an array has profile m6";
  const arrays = new Set<ArrayKind>();
  const sorted = (values: readonly string[] = []) => values.every((value, i) => i === 0 || values[i - 1]! < value);
  let arrayCount = 0;
  const types = new Map<string, string>();
  const recordArrays = inputDomain.some((parameter) => parameter.type === "array" && parameter.element === "record");
  let recordShape: string | undefined;
  let records = 0;
  let count = 0;
  for (const parameter of inputDomain) {
    if (parameter.type === "array") {
      if (++arrayCount > MAX_ARRAYS) return `inputDomain has more than ${MAX_ARRAYS} array parameters`;
      if (!sorted(parameter.literals) || !sorted(parameter.nullable)) return "an array element domain is not sorted";
      const array = arrayOf(parameter.element, parameter.literals, parameter.nullable);
      if (!arrays.has(array) && [...arrays].some((other) => arrayDomainsOverlap(array, other))) {
        return "inputDomain has overlapping array element domains with distinct representations";
      }
      arrays.add(array);
      if (parameter.element !== "record") continue;
      const shape = JSON.stringify(parameter.fields.map(({ name, type, literals, nullable }) =>
        [name, domainType(type, literals, nullable)]).sort(([a], [b]) => a! < b! ? -1 : a! > b! ? 1 : 0));
      if (recordShape !== undefined && recordShape !== shape) return "record array views have different modeled fields or types";
      recordShape = shape;
    } else if (parameter.type !== "record") continue;
    if (profile !== "m3" && profile !== "m4" && profile !== "m5" && profile !== "m6") return "a target with a record parameter has profile m3, m4, m5 or m6";
    if (++records > MAX_RECORD_PARAMETERS) return `inputDomain has more than ${MAX_RECORD_PARAMETERS} record parameters`;
    // reproduce reads all of them again for each recorded run of replay.
    count += parameter.fields.length;
    if (count > MAX_RECORD_FIELDS) return `inputDomain has more than ${MAX_RECORD_FIELDS} fields of record parameters`;
    const names = new Set<string>();
    for (const { name, type, literals, nullable } of parameter.fields) {
      if (names.has(name)) return `a record of inputDomain has the field ${name} twice`;
      names.add(name);
      // A name of more than 2,000 units has more than 1,000 characters, and is not spread into a list.
      if (name === "__proto__" || name.length > 2000 || (name.length > 1000 && [...name].length > 1000)) {
        return "a field name of inputDomain is __proto__ or longer than 1,000 characters";
      }
      const domain = recordArrays ? domainType(type, literals, nullable) : type;
      if (recordArrays && (!sorted(literals) || !sorted(nullable))) return "a record field domain is not sorted";
      if ((types.get(name) ?? domain) !== domain) return `the field ${name} has two types in inputDomain`;
      types.set(name, domain);
    }
  }
  return null;
}

// A replayed violation of a target with records shows, beside a returned value, the final heap and the
// accesses. They are of the objects of the witness, and each change has its write. A thrown error has neither.
function heapProblem({ claim, replay }: TargetResult): string | null {
  if (replay?.status !== "violation_found") return null;
  const { heap, accesses } = replay.concreteOutcome!;
  const wanted = "returned" in replay.concreteOutcome! && claim!.inputDomain.some(({ type }) => type === "record" || type === "array");
  if ((heap !== undefined) !== wanted || (accesses !== undefined) !== wanted) {
    return "replay shows the heap and accesses exactly for a returned value of a target with a record or array parameter";
  }
  if (heap === undefined || accesses === undefined) return null;
  const witness = fromFile(replay.witness!);
  const { objects } = witness;
  const elements = elementDomainsOf(witness, claim!.inputDomain);
  // By object and field name, the declared type and nullability requirements from every parameter or array
  // element view that refers to that object.
  const fieldDomains = new Map<string, Map<string, { type: ValueType; nullable?: readonly Nullish[] }[]>>();
  const addFields = (id: string, fields: readonly { name: string; type: ValueType; nullable?: readonly Nullish[] }[]) => {
    let byField = fieldDomains.get(id);
    if (!byField) fieldDomains.set(id, (byField = new Map()));
    for (const { name, type, nullable } of fields) {
      let list = byField.get(name);
      if (!list) byField.set(name, (list = []));
      list.push({ type, ...(nullable && { nullable }) });
    }
  };
  for (const [i, value] of witness.arguments.entries()) {
    const parameter = claim!.inputDomain[i];
    if (value.type === "record" && parameter?.type === "record") addFields(value.ref, parameter.fields);
  }
  for (const object of objects) {
    if (!object.elements) continue;
    const domain = elements.get(object.id);
    if (domain?.element !== "record") continue;
    for (const element of object.elements) {
      if (element.type !== "record") continue;
      for (const group of domain.fields) addFields(element.ref, group);
    }
  }
  // By object, the property names that the accesses write.
  const written = new Map(objects.map(({ id }) => [id, new Set<string>()]));
  const entry = new Map(objects.map((object) => [object.id, object]));
  for (const { operation, object, field } of accesses) {
    const before = entry.get(object);
    if (!before || (before.elements ? field === "length" && operation === "write" : !Object.hasOwn(before.fields, field))) {
      return "an access of replay names no field of an object of the witness";
    }
    if (operation === "write") written.get(object)!.add(field);
  }
  const fits = (before: InputObject, n: number) => {
    const after = heap[n]!;
    if (after.id !== before.id) return false;
    if (before.elements) {
      const domain = elements.get(before.id);
      return "length" in after && domain !== undefined && followsFrom(before, after, domain, written.get(before.id)!, entry);
    }
    const { fields } = before;
    const names = Object.keys(fields);
    const allowed = fieldDomains.get(before.id);
    return after.fields !== undefined && Object.keys(after.fields).length === names.length &&
      names.every((name) => {
        if (!Object.hasOwn(after.fields!, name)) return false;
        const afterType = after.fields![name]!.type;
        const requirements = allowed?.get(name);
        return requirements
          ? requirements.every(({ type, nullable }) => afterType === type || nullable?.includes(afterType as Nullish) === true)
          : afterType === fields[name]!.type;
      });
  };
  if (heap.length !== objects.length || !objects.every(fits)) return "replay's final heap does not fit the objects of the witness";
  if (heapText(heap) > 128 * 1024) return "replay's final heap is longer than 128 KiB";
  const unseen = objects.some(({ id, fields }, n) => Object.entries(fields ?? {}).some(([name, value]) =>
    !isDeepStrictEqual(heap[n]!.fields![name], value) && !written.get(id)!.has(name)));
  return unseen ? "a field of replay's final heap changed without a write in the accesses" : null;
}

// Effects on an element's fields follow the element objects at entry, even when a slot is later overwritten.
export function allowedAccess(
  input: Input, effects: readonly { parameter: number; elements?: true; field?: string; mode: "read" | "write" }[],
): (access: Access) => boolean {
  const arrays = new Set<string>();
  const roots = new Map<string, Set<string>>();
  for (const { id, elements } of input.objects) {
    if (!elements) continue;
    arrays.add(id);
    for (const value of elements) {
      if (value.type !== "record") continue;
      const seen = roots.get(value.ref) ?? new Set<string>();
      seen.add(id);
      roots.set(value.ref, seen);
    }
  }
  const allowed = new Set<string>();
  for (const { parameter, elements, field, mode } of effects) {
    const value = input.arguments[parameter];
    if (value?.type !== "record") continue;
    const name = field ?? ELEMENTS;
    allowed.add(key("read", value.ref, name));
    if (mode === "write") allowed.add(key("write", value.ref, name));
    if (elements && field !== undefined) allowed.add(key("read", value.ref, ELEMENTS));
  }
  return ({ operation, object, field }) => {
    if (arrays.has(object)) {
      return (field === "length" && operation === "read") || allowed.has(key(operation, object, ELEMENTS));
    }
    return allowed.has(key(operation, object, field)) ||
      [...roots.get(object) ?? []].some((root) => allowed.has(key(operation, root, field)));
  };
}

// The reason EFFECT_VIOLATED and replay.effect come together, and the access is the first one of replay that
// no effect of the claim allows.
function accessProblem({ status, reasonCode, claim, replay }: TargetResult, scope: Receipt["scope"]): string | null {
  const effect = replay?.effect;
  // With scope run the target's own reason is gone, and a TOOL_ERROR keeps a violation that contradicts the proof.
  if (scope === "targets" && status !== "TOOL_ERROR" && (reasonCode === "EFFECT_VIOLATED") !== (effect !== undefined)) {
    return "the reason EFFECT_VIOLATED and replay.effect come together";
  }
  if (effect === undefined) return null;
  // The schema gives an effect to a violation only, which has a witness and an outcome.
  const { arguments: values, objects } = fromFile(replay!.witness!);
  if (!objects.some(({ id }) => id === effect.object)) return "replay.effect names an object that is not in the witness";
  if (!replay!.concreteOutcome!.accesses?.some((access) => isDeepStrictEqual(access, effect))) {
    return "replay.effect is not in the accesses of the run";
  }
  const places = new Map<string, number>();
  for (const [i, { name }] of claim!.inputDomain.entries()) if (!places.has(name)) places.set(name, i);
  const effects = claim!.effects.map(({ root, ...effect }) => ({ ...effect, parameter: places.get(root) ?? -1 }));
  const allowed = allowedAccess({ arguments: values, objects }, effects);
  if (allowed(effect)) return "an effect of the claim allows replay.effect";
  const first = replay!.concreteOutcome!.accesses!.find((access) => !allowed(access));
  return isDeepStrictEqual(first, effect) ? null : "replay.effect is not the first access that no effect of the claim allows";
}

// The loops of a claim (M4 design "Receipt"): numbered, each with a clause, inside the function, and two are
// apart or one is inside the other.
function invariantsProblem({ claim, target }: TargetResult): string | null {
  const invariants = claim!.invariants ?? [];
  if (hasLoop(claim!) !== (claim!.invariants !== undefined)) return "claim.invariants is there exactly with the feature while or for";
  for (const [i, { id, sourceSha256, clauses }] of invariants.entries()) {
    if (id !== `invariants[${i}]` || clauses.length === 0 || !clauses.every((clause, n) => clause.id === `${id}.clauses[${n}]`)) {
      return "clause IDs are not in order";
    }
    if (sourceSha256 !== target.sourceSha256) return `${id}: sourceSha256 is not that of the target`;
  }
  const loops = invariants.map(({ loop }) => loop).sort((a, b) => a.startByte - b.startByte || b.endByte - a.endByte);
  const { start, end } = target.byteSpan!;
  // The loops around the current one, the innermost last.
  const open: typeof loops = [];
  let last: (typeof loops)[number] | undefined;
  for (const loop of loops) {
    const { startByte, endByte } = loop;
    if (startByte < start || endByte > end || endByte <= startByte) return "a loop of claim.invariants is not inside the function";
    if (last?.startByte === startByte && last.endByte === endByte) return "claim.invariants has two entries for one of its loops";
    while (open.length > 0 && open.at(-1)!.endByte <= startByte) open.pop();
    if (open.length > 0 && endByte > open.at(-1)!.endByte) return "two loops of claim.invariants cross";
    open.push(loop);
    last = loop;
  }
  return null;
}

// The callees of a claim: each is another target of this receipt that is PROVED, with the contract that the
// caller was proved with. With scope run the status of a target is that of the run.
function calleesProblem(
  { claim }: TargetResult, index: number, { targets, scope }: Receipt, digestOf: (claim: Claim) => string,
): string | null {
  if (hasCall(claim!) !== (claim!.callees !== undefined)) return "claim.callees is there exactly with the feature call";
  const seen = new Set<number>();
  // A claim that rests on a function value names its rule, and so does that of each caller.
  const value = claim!.features.includes("function-value");
  for (const { file, symbol, target, contractSha256 } of claim!.callees ?? []) {
    const callee = targets[target];
    if (target === index || callee?.target.relativePath !== file || callee.target.symbol !== symbol) {
      return `the callee ${symbol} is no target of this receipt`;
    }
    if (seen.has(target)) return `claim.callees names ${symbol} twice`;
    seen.add(target);
    if (!value && callee.claim?.features.includes("function-value")) {
      return `the callee ${symbol} has the feature function-value, and the claim of its caller has it not`;
    }
    if (callee.claim === undefined || digestOf(callee.claim) !== contractSha256) {
      return `the callee ${symbol}: contractSha256 is not that of its claim`;
    }
    if (scope === "targets" && callee.status !== "PROVED") return `the callee ${symbol} is not PROVED`;
  }
  // An import can lead back to the file of the target, through itself or a re-export, and no field says whether
  // a callee was named through one. So import-function beside callees of the own file only is accepted.
  const own = targets[index]!.target.relativePath;
  const imports = claim!.features.includes("import-function");
  if (!imports && claim!.callees?.some(({ file }) => file !== own)) return "a callee in another file needs the feature import-function";
  if (imports && claim!.callees === undefined) return "the feature import-function without a callee";
  return null;
}

// No proof of a function can rest on itself.
function checkCycles(targets: TargetResult[]): string | null {
  // false while the callees of a target are walked, true behind them.
  const done = new Map<number, boolean>();
  const cyclic = (index: number): boolean => {
    const known = done.get(index);
    if (known !== undefined) return !known;
    done.set(index, false);
    if (targets[index]?.claim?.callees?.some(({ target }) => cyclic(target))) return true;
    done.set(index, true);
    return false;
  };
  return targets.some((_, index) => cyclic(index)) ? "the callees have a cycle" : null;
}

// Version 3: one well_formed for each clause, one admission that says what the search for an input found, one
// closure_member for each member that was selected, and one closure_callee for each callee.
function addedProblem(
  { claim, obligations, backend, nonVacuity }: TargetResult, version: Receipt["schemaVersion"], clauses: string[],
): string | null {
  const of = (kind: ObligationKind) => obligations.filter((o) => o.kind === kind);
  if (version === 2) {
    return obligations.some(({ kind }) => ADDED_KINDS.has(kind)) ? "a kind of obligation that version 2 does not have" : null;
  }
  if (!isDeepStrictEqual(of("well_formed").map(({ clauseId }) => clauseId).sort(), [...clauses].sort())) {
    return "the well_formed obligations are not one for each clause of the contract";
  }
  const [admission, ...more] = of("precondition_admission");
  const found = { witness_found: "PROVED", impossible: "REJECTED", unknown: "UNKNOWN" } as const;
  if (!admission || more.length > 0 || admission.state !== (nonVacuity ? found[nonVacuity.status] : admission.state)) {
    return "not one precondition_admission obligation that agrees with nonVacuity";
  }
  const members = of("closure_member").length;
  if (backend ? members !== backend.selectedMembers.length : members === 0) return "not one closure_member obligation for each member";
  const callees = of("closure_callee").map(({ callee }) => callee!.index).sort((a, b) => a - b);
  return isDeepStrictEqual(callees, (claim!.callees ?? []).map((_, i) => i)) ? null
    : "not one closure_callee obligation for each callee";
}

// One obligation for the start and one for the round of each invariant clause, and for each call of a callee one
// for each of its effects and clauses.
function loopsAndCallsProblem({ claim, obligations }: TargetResult, targets: TargetResult[]): string | null {
  // By kind and by what the obligation is for.
  const count = new Map<string, number>();
  for (const { kind, clauseId, callee } of obligations) {
    const of = key(kind, ...(callee ? [String(callee.index), callee.id ?? ""] : [clauseId ?? ""]));
    count.set(of, (count.get(of) ?? 0) + 1);
    if (claim!.invariants === undefined && kind.startsWith("loop_")) return `an obligation of the kind ${kind} without a loop`;
  }
  const counted = (kind: ObligationKind, ...of: string[]) => count.get(key(kind, ...of)) ?? 0;
  for (const { clauses } of claim!.invariants ?? []) {
    for (const { id } of clauses) {
      if (counted("invariant_entry", id) !== 1 || counted("invariant_kept", id) !== 1) {
        return `the invariant clause ${id} has not one obligation for the start and one for the round`;
      }
    }
  }
  // What the loop above has not counted is an unknown clause.
  let effects = 0;
  let requires = 0;
  for (const [index, { symbol, target }] of (claim!.callees ?? []).entries()) {
    const callee = targets[target]!.claim!;
    const calls = counted("call_transfer", String(index), "");
    if (calls === 0) return `the callee ${symbol} has no call_transfer obligation`;
    const each = (kind: ObligationKind, items: { id: string }[]) =>
      items.every(({ id }) => counted(kind, String(index), id) === calls);
    const required = [...callee.preconditions, ...domainsOf(callee).map((id) => ({ id }))];
    if (!each("call_effect", callee.effects) || !each("call_requires", required)) {
      return `the calls of ${symbol} have not one call_effect and call_requires obligation for each effect and clause`;
    }
    effects += calls * callee.effects.length;
    requires += calls * required.length;
  }
  const callees = claim!.callees?.length ?? 0;
  let found = { call_effect: 0, call_requires: 0 };
  for (const { kind, callee } of obligations) {
    if (callee && callee.index >= callees) return `a call_transfer, call_effect or call_requires obligation of no callee`;
    if (kind === "call_effect" || kind === "call_requires") found[kind]++;
  }
  return found.call_effect === effects && found.call_requires === requires
    ? null : "a call_effect or call_requires obligation for no effect or clause of its callee";
}

// The IDs under which a call checks the domains that its callee assumes: of its parameters, and of the fields of
// them on which it has an effect.
function domainsOf({ inputDomain, effects }: Claim): string[] {
  return [
    ...inputDomain.flatMap((parameter, i) =>
      (parameter.type !== "record" && (parameter.literals || parameter.nullable) ? [`domain[${i}]`] : [])),
    ...effects.flatMap(({ root, field }) => {
      const i = inputDomain.findIndex(({ name }) => name === root);
      const parameter = inputDomain[i];
      const found = parameter?.type === "record" ? parameter.fields.find(({ name }) => name === field) : undefined;
      return found?.literals || found?.nullable
        ? [`domain[${i}].${field}`] : [];
    }),
  ];
}

// The clause that trace.ts found false on an input.
function traceProblem(result: TargetResult, targets: TargetResult[], scope: Receipt["scope"]): string | null {
  const { status, reasonCode, claim, backend, trace, obligations, target } = result;
  const wanted = reasonCode === "INVARIANT_FALSE" ? "invariant" : reasonCode === "CALL_PRECONDITION_FALSE" ? "call_requires" : undefined;
  if (wanted && trace?.first?.kind !== wanted) return `${reasonCode} without a trace that found such a clause false`;
  if (!trace) return null;
  if (!hasLoopOrCall(claim!)) return "a trace of a target without a loop and a call";
  if (backend!.decision === "success" || (scope === "targets" && status === "PROVED")) return "a trace after a proof that succeeded";
  const { input, first } = trace;
  if (input && (isTooLarge(fromFile(input)) || checkInput(fromFile(input), claim!.inputDomain) !== null)) {
    return "the input of the trace does not fit the parameters or is longer than 128 KiB";
  }
  if (!first) return null;
  const { kind, clauseId, callee, iteration, span, state } = first;
  const invariant = kind === "invariant";
  if ((callee !== undefined) === invariant || (iteration === null) === invariant || span.file !== target.relativePath || reversed(span)) {
    return "trace.first does not have the form of its kind";
  }
  const clauses = invariant ? claim!.invariants?.flatMap((entry) => entry.clauses)
    : targets[claim!.callees?.[callee!]?.target ?? -1]?.claim?.preconditions;
  if (!clauses?.some(({ id }) => id === clauseId)) return "the trace names an unknown clause";
  // A false invariant stands at its loop, which bundle.ts finds in the source, and a false requires at a call
  // that has an obligation of that clause.
  const loop = invariant ? claim!.invariants!.find((entry) => entry.clauses.some(({ id }) => id === clauseId))!.loop : undefined;
  const placed = loop ? span.startByte === loop.startByte && span.endByte === loop.endByte : obligations.some((o) =>
    o.kind === "call_requires" && o.callee?.index === callee && o.callee?.id === clauseId && isDeepStrictEqual(o.sourceSpan, span));
  if (!placed) return "the span of trace.first is not that of the loop or the call of its clause";
  if (state && Buffer.byteLength(JSON.stringify(state)) > MAX_TRACE_STATE) return "the state of the trace is longer than 128 KiB";
  if (!wanted) return null;
  const open = obligations.some((o) => (o.state === "REJECTED" || o.state === "UNKNOWN") && (invariant
    ? (o.kind === "invariant_entry" || o.kind === "invariant_kept") && o.clauseId === clauseId
    : o.kind === "call_requires" && o.callee?.index === callee && o.callee?.id === clauseId));
  return open ? null : "the clause that the trace found false is neither rejected nor unknown";
}

export const MAX_TRACE_STATE = 128 * 1024;

// The rule of a `return` of a value of the result type.
function returnRule({ type, nullable }: ClaimResult): string {
  if (nullable) return "return-tagged";
  return type === "bigint" ? "return" : `return-${type}`;
}

// The capabilities of a claim are those of its rules, of the types of its inputs and result and of the results of
// its callees.
function featuresProblem({ features, inputDomain, result, callees }: Claim, targets: TargetResult[], version: ReceiptVersion): string | null {
  const used = features.filter((feature) => !CAPABILITY_IDS.has(feature));
  const unknown = used.find((feature) => !RULE_IDS.has(feature));
  if (unknown !== undefined) return `the feature ${unknown} is no rule and no capability`;
  const resultRule = result && returnRule(result);
  if (resultRule && (used.some((rule) => /^return(-|$)/.test(rule) && rule !== resultRule) ||
    (version === RECEIPT_VERSION && !used.includes(resultRule)))) {
    return "the rules of return in features are not that of claim.result";
  }
  const results = [result, ...(callees ?? []).map(({ target }) => targets[target]?.claim?.result)].filter((one) => one !== undefined);
  // A base type below `| null` or `| undefined` that no field of the claim names: that of a field of a record
  // that the body makes. A claim before version 4 names no result, so there any tagged value can hide one.
  const hidden = features.includes(version === RECEIPT_VERSION ? "initial-field-tagged" : "scalar.tagged") || features.includes("tagged-array-domain");
  return capabilitiesFit(features, inputDomain, results, hidden) ? null
    : "the capabilities in features are not those of its rules and of the types that it names";
}

// The constants of a claim stand with their rules, each once, in the order of their files and places.
function constantsProblem({ constants, features }: Claim): string | null {
  if (features.some((feature) => feature.startsWith("constant-")) !== (constants !== undefined)) {
    return "claim.constants is there exactly with a feature constant-";
  }
  // One rule for each type that a constant of the claim has.
  const types = new Set((constants ?? []).map(({ value }) => `constant-${value.type}`));
  const named = features.filter((feature) => feature.startsWith("constant-"));
  if (named.length !== types.size || !named.every((feature) => types.has(feature))) {
    return "the features constant- are not those of the types of claim.constants";
  }
  for (const [i, { file, span }] of (constants ?? []).entries()) {
    if (span.endByte < span.startByte || span.endUtf16 < span.startUtf16) return "a span ends before it starts";
    const last = constants![i - 1];
    if (last && (last.file > file || (last.file === file && last.span.startByte >= span.startByte))) {
      return "claim.constants are not in order, or one is listed twice";
    }
  }
  return null;
}

// The identity of profile m4 names every file that the container got. A target of profile m3, without a loop
// and a call, names them when it imports files: an imported module has the path of its source.
function filesProblem(files: WorkFile[] | undefined, claim: Claim): string | null {
  // m5 is that of strings: with a loop or a call it names files as m4 does, and else as m3 does.
  const profile = claim.profile !== "m5" && claim.profile !== "m6" ? claim.profile : hasLoopOrCall(claim) ? "m4" : "m3";
  if (!files) return profile === "m4" ? "executionIdentity of profile m4 names no files" : null;
  if (profile !== "m4" && !(profile === "m3" && files.some(({ path }) => path !== undefined))) {
    return "executionIdentity names files only in profile m4, and in profile m3 with those of imported modules";
  }
  return files.every(({ name }, i) => i === 0 || files[i - 1]!.name < name)
    ? null : "the files of executionIdentity are not sorted by name, each once";
}

function checkTarget(result: TargetResult, index: number, receipt: Receipt, digestOf: (claim: Claim) => string): string | null {
  const { scope, options, inputs, targets } = receipt;
  const { target, status, diagnostics, claim, obligations, backend, nonVacuity, replay } = result;
  const parts = checkParts(result, scope) ?? checkSpans(diagnostics);
  if (parts !== null) return parts;
  if ((target.utf16Span && backwards(target.utf16Span)) || (target.byteSpan && backwards(target.byteSpan))) {
    return "a span ends before it starts";
  }
  if (claim === undefined) return null;
  if (claim.result && replay?.status === "violation_found" && replay.concreteOutcome && "returned" in replay.concreteOutcome) {
    const returned = replay.concreteOutcome.returned.type;
    if (isNullish(returned) ? !claim.result.nullable?.includes(returned) : returned !== claim.result.type) {
      return "replay's returned value fits claim.result";
    }
  }
  const numbered = (clauses: Clause[], list: string) => clauses.every((clause, i) => clause.id === `${list}[${i}]`);
  if (!numbered(claim.preconditions, "requires") || !numbered(claim.postconditions, "ensures")) return "clause IDs are not in order";
  const domain = claim.inputDomain.flatMap((parameter) => (parameter.type === "record" ? parameter.fields : [parameter]));
  const strings = domain.some(({ type }) => type === "string");
  const tagged = claim.inputDomain.some((parameter) => "nullable" in parameter && parameter.nullable !== undefined);
  const profile = profileOf(claim.features, false);
  if ((profile === "m6") !== (claim.profile === "m6")) return "a target with an array or quantified contract, and no other, has profile m6";
  const needsM6 = profile === "m6";
  if ((strings && !hasStrings(claim)) || (tagged && !claim.features.includes("scalar.tagged")) ||
    (!needsM6 && (profile === "m5") !== (claim.profile === "m5"))) {
    return "a target with a string, a tagged value or another form of M5, and no other, has profile m5";
  }
  if (claim.profile !== "m4" && claim.profile !== "m5" && claim.profile !== "m6" && (hasLoopOrCall(claim) || result.trace !== undefined)) {
    return "a target with a loop or a call has profile m4";
  }
  const wrongClosure = invariantsProblem(result) ?? calleesProblem(result, index, receipt, digestOf);
  if (wrongClosure !== null) return wrongClosure;
  const wrongDomain = domainProblem(claim);
  if (wrongDomain !== null) return wrongDomain;
  const closure = closureOf(index, (at) => targets[at] && { file: targets[at].target.relativePath, symbol: targets[at].target.symbol, claim: targets[at].claim });
  const assumptions = assumptionsOf(target.relativePath, claim.inputDomain, claim.preconditions, claim.effects, closure,
    hasStrings(claim), hasArrays(claim), claim.features.includes("heap.array.tagged"), claim);
  if (!isDeepStrictEqual(claim.assumptions, assumptions)) {
    return "the assumptions are not those of the claim";
  }
  if (claim.features.some((feature, i) => i > 0 && feature <= claim.features[i - 1]!)) return "features are not sorted, or one is listed twice";
  if (claim.searchedFiles?.some(({ path }, i, all) => i > 0 && path <= all[i - 1]!.path)) return "searchedFiles are not sorted by path, each once";
  const wrongEffects = effectsProblem(claim);
  if (wrongEffects !== null) return wrongEffects;
  const wrongConstants = constantsProblem(claim);
  if (wrongConstants !== null) return wrongConstants;
  // Version 2 wrote one ID, such as `return`, for every type of value, so its capabilities cannot be derived from
  // the IDs of today. No version 2 receipt has the profile m5, or a rule that brings it.
  const old = receipt.schemaVersion === 2 && claim.profile !== "m5";
  if (old && profileOf(capabilitiesOf(claim.features, []).capabilities, false) === "m5") {
    return "a claim of version 2 has no rule of the profile m5";
  }
  const wrongFeatures = old ? null : featuresProblem(claim, targets, receipt.schemaVersion);
  if (wrongFeatures !== null) return wrongFeatures;

  const count = KINDS.map(() => 0);
  let last = 0;
  for (const { id, kind, clauseId, origin, sourceSpan, silverSpan, sourceSha256 } of obligations) {
    const rank = KINDS.indexOf(kind);
    if (rank < last || id !== `${kind}:${count[rank]!++}`) return `obligation ${id} is not in order`;
    last = rank;
    // Admission has no clause, and stands at the first requires clause where there is one.
    const contract = clauseId !== undefined || (kind === "precondition_admission" && claim.preconditions.length > 0);
    if (kind === "precondition_admission" && origin !== (contract ? "contract" : "source")) return `obligation ${id} has another origin`;
    if (sourceSpan.file !== (contract ? "contracts.json" : target.relativePath)) return `obligation ${id} names another file`;
    if (sourceSha256 !== (contract ? inputs.contractDigest : target.sourceSha256)) {
      return `obligation ${id}: sourceSha256 is not the hash of its file`;
    }
    const { startLine, startColumn, endLine, endColumn } = silverSpan;
    if (reversed(sourceSpan) || endLine < startLine || (endLine === startLine && endColumn < startColumn)) {
      return `obligation ${id}: a span ends before it starts`;
    }
  }
  // One obligation for each ensures clause.
  const ensures = claim.postconditions.map((clause) => clause.id);
  const proved = obligations.filter((o) => o.kind === "postcondition").map((o) => o.clauseId!);
  if (JSON.stringify([...proved].sort()) !== JSON.stringify([...ensures].sort())) {
    return "the postcondition obligations are not one for each ensures clause";
  }
  const clauses = new Set([...ensures, ...claim.preconditions.map((clause) => clause.id)]);
  const effects = new Set(claim.effects.map((effect) => effect.id));
  const invariantClauses = new Set((claim.invariants ?? []).flatMap((entry) => entry.clauses.map((clause) => clause.id)));
  for (const { id, kind, clauseId } of obligations) {
    if (kind === "frame" || kind === "permission_return") {
      if (!effects.has(clauseId!)) return `obligation ${id} names an unknown effect`;
      continue;
    }
    if (clauseId === undefined) continue;
    // A clause of an invariant has its two obligations and those of its divisions and powers.
    const known = kind === "invariant_entry" || kind === "invariant_kept" ? invariantClauses.has(clauseId)
      : clauses.has(clauseId) || ((kind === "contract_division" || kind === "contract_exponent" || kind === "contract_index" || kind === "contract_read_effect" || kind === "contract_range" || kind === "well_formed" || kind === "narrowing") && invariantClauses.has(clauseId));
    if (!known) return "an obligation names an unknown clause";
  }
  const wrongAdded = addedProblem(result, receipt.schemaVersion, [...clauses, ...invariantClauses]);
  if (wrongAdded !== null) return wrongAdded;
  const wrongCalls = loopsAndCallsProblem(result, targets);
  if (wrongCalls !== null) return wrongCalls;
  if (!effectObligationsFit(obligations, claim.effects, claim.inputDomain, closure.recordArrays)) return "not one frame or permission_return obligation for each effect that needs one";
  if (!elementLinesFit(obligations, claim)) return "not the element_frame or element_return obligations of the arrays of the claim";
  const recordFrames = obligations.filter(({ kind }) => kind === "record_frame").length;
  const recordReturns = obligations.filter(({ kind }) => kind === "record_return").length;
  if (recordFrames !== recordReturns || (!closure.recordArrays && recordFrames > 0)) {
    return "the record-frame and permission obligations do not fit the claim";
  }
  if (closure.recordArrays) {
    const recordedFields = new Map(claim.inputDomain.flatMap((parameter) => "fields" in parameter ? parameter.fields : [])
      .map(({ name, nullable }) => [name, nullable ? 2 : 1] as const));
    const least = [...recordedFields.values()].reduce<number>((sum, cells) => sum + cells, 0);
    if (recordFrames < least || recordFrames > 2 * MAX_RECORD_FIELDS) return "the record-frame count does not cover the modeled fields";
  }
  // The body is not here. The features say whether it writes a field, and whether it or a clause reads one.
  const has = (kind: ObligationKind) => obligations.some((o) => o.kind === kind);
  if (has("write_effect") !== usesAny(claim, "write-field", "write-element")) {
    return "write_effect obligations and the features write-field and write-element come together";
  }
  if (has("read_effect") && !usesAny(claim, "read-field", "read-element")) return "a read_effect obligation without the feature read-field";
  // Each access to an element has its index_bounds. With fields too, the obligations do not say which are elements.
  const number = (kind: ObligationKind) => obligations.filter((o) => o.kind === kind).length;
  const bounds = number("index_bounds");
  if (bounds !== number("read_effect") + number("write_effect") &&
    (!usesAny(claim, "read-field", "write-field") || (bounds === 0 && usesAny(claim, "write-element")))) {
    return "not one index_bounds obligation for each access to an element";
  }
  if (sharedPosition(obligations)) return "two obligations of one kind are at one place in the Viper program";

  const witnesses = [nonVacuity?.witness, replay?.witness];
  if (witnesses.some((witness) => witness && isTooLarge(fromFile(witness)))) return "a witness is longer than 128 KiB";
  const fits = (witness: FileInput) => checkInput(fromFile(witness), claim.inputDomain) === null;
  if (nonVacuity?.witness && !fits(nonVacuity.witness)) return "the nonVacuity witness does not fit the parameters";
  if (replay?.witness && !fits(replay.witness)) return "the replay witness does not fit the parameters";
  if (typeof replay?.clauseId === "string" && !ensures.includes(replay.clauseId)) return "replay names an unknown clause";
  const identity = replay?.executionIdentity;
  const wrongFiles = identity && filesProblem(identity.files, claim);
  if (wrongFiles) return wrongFiles;
  // The receipt has no source, so only reproduce can say whether the target needs the added export.
  if (identity?.addedExport !== undefined && identity.addedExport !== target.symbol) {
    return "executionIdentity has an addedExport that is not the name of the target";
  }
  const access = accessProblem(result, scope) ?? heapProblem(result) ?? traceProblem(result, targets, scope);
  if (access !== null) return access;

  if (claim.profile === "m4" && !hasLoopOrCall(claim)) return "profile m4 is that of a target with a loop or a call";
  if (backend !== undefined && backend.budget !== Math.ceil(options.timeoutMs / 1000)) return "budget is not the proof time";
  if (status === "PROVED") {
    const observed = new Set(backend!.observedMembers);
    if (!backend!.selectedMembers.every((member) => observed.has(member))) return "PROVED without a check of every member";
  }
  return null;
}
