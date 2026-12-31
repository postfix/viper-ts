// The helpers that the pinned TypeScript writes into its output, by name: the SHA-256 of the declaration without
// its white space. A declaration is taken for a helper only when it has exactly this text. Another compiler or
// another version writes other text, which is then judged like any code.
import { createHash } from "node:crypto";
import { SyntaxKind, type Node, type SourceFile } from "typescript/ast";

const HELPERS: Readonly<Record<string, string>> = {
  __addDisposableResource: '61f04b824e3316a195f03d1a4211800bb33719d81925eaaf09d069153448baa6',
  __asyncDelegator: 'ed77f0f378a8066798a9d233e114cb9ec33a15827398de1c564f0a110e89160b',
  __asyncGenerator: 'b11fd1ad0a3f9fcbacfb34ae2afd4ac497383dcbfafe7242788966c72e78049c',
  __asyncValues: 'e50b029e800cd3a412f3c80d324b8d83573fdcf97a511ab53baeaad85cdf3a81',
  __await: '9718c9d1e118ce009f8968bad8fc27ff32df020b3908aad647be863266710143',
  __awaiter: 'f7679992a5095ff1f23ecaa904ad661ee252f4e2cf22a2bf2cb379d70f9e9de3',
  __classPrivateFieldGet: '0c9724803d2e754f5f5870862e4b99f3717d59520ef93dc7bcf5920d77d739f4',
  __classPrivateFieldIn: 'f0733710acb4255d068d9f130aa0d6c85888f026e2ea9e31fe19dc88a6f12adf',
  __classPrivateFieldSet: '3957e15f7b13a3f9e8e287b7956be18deffc838f917d9b4d63fb370e8a20384a',
  __createBinding: '86bba6607d3a6299854294b63bfe02088e78d76a3765800b4cbef0dead2b339f',
  __decorate: 'c8e8f11fb5c5b4a950edcaff55716a04cf063d74f532e9bb0f85fcbc97e59104',
  __disposeResources: '07652c34d4aa033e188183398a3fee001b18ab5d68fe7002dba6bf0abfccda3d',
  __esDecorate: '11f3b794dc40cc3de075ab6e8b2e726c1ab3ffa1b4dd42e4890daa85abd184c5',
  __exportStar: '631630bc02d6f7f759923b6b4ac4b0ce435f7dfd5bce7ecc781d2a6c7d367aae',
  __importDefault: '2e065dc4c6bcdccd549dcb5fd5e48a261745d7174ffd6144db8c2c5b928470db',
  __importStar: '5f8c21c43308653968f4e047d40ab22277695c42f39f4bcda02f8c882e95e6ec',
  __metadata: '2382f47be502a234be68e40aea0c05cdc4c7d1e8c7a0c91bba4d2ede2f5edadb',
  __param: '9b62a23c968a031dee70badcd8b18f06d4d50be00d621a75b8a31206e52ce16c',
  __propKey: 'f9c6791cb10e076a016101c7f830f6fa287db610a99c964ba57463ff86fe0b88',
  __rest: '884ce2a0d809bf8fccc42197dadff8ffef09b223caa1cf08e959bfe5873b8942',
  __runInitializers: 'b432748ea34c8645b44545e2c64a84779a69007bc1bda371c82658d08e1edf8e',
  __setFunctionName: 'c25b0dbd56ceab45210340fcc68a36b80a714c0d0852efedda50dcbefa3000c9',
  __setModuleDefault: '26305541c37130a6f29c9446714982e2296b3da66f0d00f5136f8a4d378373ef',
};

const answers = new WeakMap<Node, boolean>();

// Whether the statement is one of them.
function isHelper(statement: Node, file: SourceFile): boolean {
  let found = answers.get(statement);
  if (found === undefined) {
    found = false;
    if (statement.kind === SyntaxKind.VariableStatement) {
      const { declarations } = (statement as unknown as { declarationList: { declarations: readonly { name: Node }[] } }).declarationList;
      const name = (declarations[0]!.name as unknown as { text?: string }).text;
      if (declarations.length === 1 && name !== undefined && Object.hasOwn(HELPERS, name)) {
        const text = file.text.slice(statement.getStart(file), statement.end).replace(/\s+/g, "");
        found = createHash("sha256").update(text).digest("hex") === HELPERS[name];
      }
    }
    answers.set(statement, found);
  }
  return found;
}

// Whether the value is handed to `__metadata` as a design type, also in a list or as a branch of `?:`, which the
// compiler writes. Who receives it there the text does not say: the helper, another function under its name, or
// what `Reflect.metadata` is.
export function handedAsDesignType(value: Node): boolean {
  let at = value;
  for (;;) {
    const up = at.parent as unknown as {
      kind: SyntaxKind; condition?: Node; expression?: Node; arguments?: readonly Node[]; operatorToken?: { kind: SyntaxKind }; right?: Node;
    };
    if (up.kind === SyntaxKind.ParenthesizedExpression || up.kind === SyntaxKind.ArrayLiteralExpression
      || (up.kind === SyntaxKind.ConditionalExpression && up.condition !== at)) { at = at.parent; continue; }
    if (up.kind !== SyntaxKind.CallExpression || !up.arguments!.includes(at)) return false;
    // Also `(0, tslib_1.__metadata)(…)`.
    let callee = up.expression as unknown as { kind: SyntaxKind; expression?: unknown; right?: unknown; name?: { text: string }; text?: string };
    while (callee.kind === SyntaxKind.ParenthesizedExpression || callee.kind === SyntaxKind.BinaryExpression) {
      callee = (callee.expression ?? callee.right) as typeof callee;
    }
    return (callee.name?.text ?? callee.text) === "__metadata";
  }
}

// The helpers that a call by their name surely reaches. Their names are declared at the start of the file, before
// anything has run that could put something else under one, and stand nowhere else in it but as what is called:
// nothing writes, declares again or shadows them. `nodes` are all nodes of the file.
export function calledHelpers(file: SourceFile, nodes: readonly Node[]): ReadonlySet<string> {
  const names = helpersOf(file);
  if (names.size === 0) return names;
  let leading = 0;
  let first = true;
  for (const statement of file.statements) {
    const { expression } = statement as unknown as { expression?: Node };
    if (first && statement.kind === SyntaxKind.ExpressionStatement && expression?.kind === SyntaxKind.StringLiteral) { /* "use strict" */ }
    else if (isHelper(statement, file)) leading++;
    else break;
    first = false;
  }
  // A helper after other code of the file.
  if (leading !== file.statements.filter((statement) => isHelper(statement, file)).length) return new Set();
  for (const node of nodes) {
    const { text } = node as unknown as { text?: unknown };
    if (typeof text !== "string" || !names.has(text) || inEmittedHelper(node, file)) continue;
    const { kind, expression } = node.parent as unknown as { kind: SyntaxKind; expression?: Node };
    if (kind !== SyntaxKind.CallExpression || expression !== node) return new Set();
  }
  return names;
}

// Whether `node` is part of a helper that the compiler wrote.
export function inEmittedHelper(node: Node, file: SourceFile): boolean {
  let at = node;
  while (at.parent && at.parent.kind !== SyntaxKind.SourceFile) at = at.parent;
  return isHelper(at, file);
}

// The names of the helpers that the file declares with their exact text.
export function helpersOf(file: SourceFile): ReadonlySet<string> {
  return new Set(file.statements.flatMap((statement) => (isHelper(statement, file)
    ? [((statement as unknown as { declarationList: { declarations: readonly { name: { text: string } }[] } }).declarationList.declarations[0]!.name.text)]
    : [])));
}
