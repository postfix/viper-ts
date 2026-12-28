// Record types (M3 design "Record types"). Read from the syntax and the symbols only: asked for a type, the
// compiler's client would convert the text of a literal type on the main thread.
import { SymbolFlags, type Checker, type Symbol } from 'typescript/async';
import {
  SyntaxKind, type Identifier, type InterfaceDeclaration, type LiteralTypeNode, type StringLiteral, type UnionTypeNode, type MethodSignatureDeclaration, type Node,
  type ArrayTypeNode, type ParenthesizedTypeNode, type PropertySignatureDeclaration, type TupleTypeNode, type TypeOperatorNode, type TypeAliasDeclaration, type TypeElement,
  type TypeLiteralNode, type TypeNode, type TypeReferenceNode,
} from 'typescript/ast';
import { domainType, stringText, type Nullish, type ValueType } from '../values.ts';
import { MAX_STRING_LITERAL, stringLiteralValue } from './string-literal.ts';
import type { ProjectTarget } from './project.ts';

// Design "Types": how many type aliases in a row are followed.
const MAX_ALIASES = 100;
export const MAX_LITERALS = 100;

export type Member =
  // `literals`: the only strings that a literal union allows, sorted, in the form of a file. `nullable`: what
  // the field can be beside its base type, sorted.
  | { kind: 'value'; type: ValueType; readonly: boolean; literals?: readonly string[]; nullable?: readonly Nullish[] }
  | { kind: 'optional' | 'other' | 'method' };

export interface RecordType {
  /** The interface, type literal or object literal that declares it. */
  declaration: Node | undefined;
  members: ReadonlyMap<string, Member>;
}

/** A field that the target reads, writes, creates or names in an effect, with its one type. */
export interface Field { name: string; type: ValueType; literals?: readonly string[]; nullable?: readonly Nullish[] }

type End =
  // `nullable`: what the type allows beside its base type, sorted.
  | { kind: 'value'; type: ValueType; literals?: readonly string[]; nullable?: readonly Nullish[] }
  | { kind: 'members'; declaration: TypeLiteralNode | InterfaceDeclaration }
  // An array or a tuple as written, for readArrayType. `paths` has the files that declare the name `Array` or
  // `ReadonlyArray`, when it is written with that name.
  | { kind: 'array'; node: TypeNode; paths: string[] }
  // `cause` says why a named type is not accepted.
  | { kind: 'refused'; cause?: string }
  | { kind: 'unreadable'; path: string };

/** Where a written type ends, and the number of aliases it goes through. */
export type Followed = End & { aliases: number };

/**
 * The answer for each name followed in one function, so that no chain is followed twice; undefined after too
 * many aliases. The key is the symbol object, which the client keeps while the project is open: it promises no
 * id that is unique over files.
 */
export type Known = Map<Symbol, Followed | undefined>;

const KEYWORDS = new Map<SyntaxKind, ValueType>([
  [SyntaxKind.BigIntKeyword, 'bigint'], [SyntaxKind.BooleanKeyword, 'boolean'], [SyntaxKind.NumberKeyword, 'number'],
  [SyntaxKind.StringKeyword, 'string'],
]);

/** Follows parentheses, aliases and imports. Undefined when more than 100 aliases stand in a row. */
export async function followType(
  node: TypeNode, checker: Checker, known: Known, readable: ProjectTarget['readable'], depth = 0,
): Promise<Followed | undefined> {
  // The names passed on the way, each of which gets the answer.
  const passed: Symbol[] = [];
  let end: Followed | undefined;
  const refused = (cause?: string): Followed => ({ kind: 'refused', cause, aliases: 0 });
  for (;;) {
    while (node.kind === SyntaxKind.ParenthesizedType) node = (node as ParenthesizedTypeNode).type;
    const keyword = KEYWORDS.get(node.kind);
    if (keyword) {
      end = { kind: 'value', type: keyword, aliases: 0 };
      break;
    }
    if (node.kind === SyntaxKind.LiteralType && (node as LiteralTypeNode).literal.kind === SyntaxKind.StringLiteral) {
      const literal = (node as LiteralTypeNode).literal as StringLiteral;
      const file = literal.getSourceFile();
      const value = stringLiteralValue(file.text.slice(literal.getStart(file), literal.end));
      end = value === literal.text && value.length <= MAX_STRING_LITERAL
        ? { kind: 'value', type: 'string', literals: [stringText(value)], aliases: 0 } : refused();
      break;
    }
    if (node.kind === SyntaxKind.UnionType) {
      // A name that stands for this union again, directly or through others, finds no strings.
      for (const name of passed) known.set(name, refused());
      end = await unionOf(node as UnionTypeNode, checker, known, readable, depth);
      if (!end) return undefined;
      break;
    }
    if (node.kind === SyntaxKind.TypeLiteral) {
      end = { kind: 'members', declaration: node as TypeLiteralNode, aliases: 0 };
      break;
    }
    if (arrayForm(node)) {
      end = { kind: 'array', node, paths: [], aliases: 0 };
      break;
    }
    if (node.kind === SyntaxKind.TypeReference) {
      const { typeName, typeArguments } = node as TypeReferenceNode;
      if (typeArguments?.length === 1 && typeName.kind === SyntaxKind.Identifier &&
        ['Array', 'ReadonlyArray'].includes((typeName as Identifier).text)) {
        const declarations = (await checker.getSymbolAtLocation(typeName))?.declarations ?? [];
        end = declarations.length > 0 ? { kind: 'array', node, paths: declarations.map(({ path }) => path), aliases: 0 } : refused();
        break;
      }
    }
    // Otherwise only the plain name of an alias or an interface.
    end = refused();
    if (node.kind !== SyntaxKind.TypeReference) break;
    const { typeName, typeArguments } = node as TypeReferenceNode;
    if (typeArguments || typeName.kind !== SyntaxKind.Identifier) break;
    let symbol = await checker.getSymbolAtLocation(typeName);
    if (!symbol) break;
    if (known.has(symbol)) {
      end = known.get(symbol);
      break;
    }
    if (passed.length >= MAX_ALIASES) {
      // Too long from the first name. The names behind it may still be short enough.
      known.set(passed[0]!, undefined);
      return undefined;
    }
    passed.push(symbol);
    const { text } = typeName as Identifier;
    const several = `${text} has more than one declaration`;
    if (symbol.flags & SymbolFlags.Alias) {
      // An import. Its own name must not be merged with anything either.
      if (symbol.declarations?.length !== 1) {
        end = refused(several);
        break;
      }
      symbol = await checker.getAliasedSymbol(symbol);
    }
    if (symbol?.declarations?.length !== 1) {
      if (symbol?.declarations?.length) end = refused(several);
      break;
    }
    // The declaration's file is asked for, and a long number at its start would crash the compiler.
    const { path } = symbol.declarations[0]!;
    if (!readable(path)) {
      end = { kind: 'unreadable', path, aliases: 0 };
      break;
    }
    const declaration = await symbol.declarations[0]!.resolve();
    if (declaration?.kind === SyntaxKind.InterfaceDeclaration) {
      const { typeParameters, heritageClauses } = declaration as InterfaceDeclaration;
      if (typeParameters) end = refused(`${text} has type parameters`);
      else if (heritageClauses?.length) end = refused(`${text} uses extends`);
      else end = { kind: 'members', declaration: declaration as InterfaceDeclaration, aliases: 0 };
      break;
    }
    if (declaration?.kind !== SyntaxKind.TypeAliasDeclaration) break;
    const alias = declaration as TypeAliasDeclaration;
    if (alias.typeParameters) {
      end = refused(`${text} has type parameters`);
      break;
    }
    node = alias.type;
  }
  const aliases = passed.length + (end?.aliases ?? 0);
  passed.forEach((name, i) => known.set(name, end && { ...end, aliases: aliases - i }));
  return end && aliases <= MAX_ALIASES ? { ...end, aliases } : undefined;
}

// `T[]` and a tuple, both also behind `readonly`.
function arrayForm(node: TypeNode): boolean {
  if (node.kind === SyntaxKind.TypeOperator && (node as TypeOperatorNode).operator === SyntaxKind.ReadonlyKeyword) {
    node = (node as TypeOperatorNode).type;
  }
  return node.kind === SyntaxKind.ArrayType || node.kind === SyntaxKind.TupleType;
}

const UNION = 'a union type holds one of bigint, boolean, number, string or string literals, and null or undefined';

// The `null` or `undefined` that a member of a union is, if it is one.
function nullishMember(part: TypeNode): Nullish | undefined {
  while (part.kind === SyntaxKind.ParenthesizedType) part = (part as ParenthesizedTypeNode).type;
  if (part.kind === SyntaxKind.UndefinedKeyword) return 'undefined';
  return part.kind === SyntaxKind.LiteralType && (part as LiteralTypeNode).literal.kind === SyntaxKind.NullKeyword
    ? 'null' : undefined;
}

// A union of one base type, as itself or as literals of strings, with `null`, `undefined`, both or neither.
// Undefined as for followType.
async function unionOf(
  node: UnionTypeNode, checker: Checker, known: Known, readable: ProjectTarget['readable'], depth: number,
): Promise<Followed | undefined> {
  const literals = new Set<string>();
  const nullable = new Set<Nullish>();
  const bases = new Set<ValueType>();
  // Whether a member gives its base type without literals, and whether one gives literals.
  let whole = false;
  let listed = false;
  let aliases = 0;
  const refused = (cause: string): Followed => ({ kind: 'refused', cause, aliases: 0 });
  for (const part of node.types) {
    const nullish = nullishMember(part);
    if (nullish) {
      nullable.add(nullish);
      continue;
    }
    const found = depth < MAX_ALIASES ? await followType(part, checker, known, readable, depth + 1) : undefined;
    if (!found) return undefined;
    if (found.kind === 'unreadable') return found;
    if (found.kind === 'members') return refused('a record type cannot be in a union');
    if (found.kind === 'array') return refused('an array type cannot be in a union');
    if (found.kind === 'refused') return refused(found.cause ?? UNION);
    bases.add(found.type);
    if (found.literals) listed = true;
    else whole = true;
    // One over the limit is enough to say that there are too many.
    for (const literal of found.literals ?? []) if (literals.size <= MAX_LITERALS) literals.add(literal);
    for (const other of found.nullable ?? []) nullable.add(other);
    aliases = Math.max(aliases, found.aliases);
  }
  const [type, other] = [...bases];
  if (type === undefined || other !== undefined || (whole && listed)) return refused(UNION);
  return {
    kind: 'value', type, aliases,
    ...(listed && { literals: [...literals].sort() }), ...(nullable.size > 0 && { nullable: [...nullable].sort() }),
  };
}

// Why a member refuses its type, or its name.
function memberName(member: TypeElement): { name: string } | { cause: string } {
  switch (member.kind) {
    case SyntaxKind.PropertySignature:
    case SyntaxKind.MethodSignature: {
      const { name } = member as PropertySignatureDeclaration | MethodSignatureDeclaration;
      if (name.kind !== SyntaxKind.Identifier) return { cause: 'a member has a quoted, numeric or computed name' };
      const { text } = name as Identifier;
      return text === '__proto__' ? { cause: 'a member is named __proto__' } : { name: text };
    }
    case SyntaxKind.GetAccessor:
    case SyntaxKind.SetAccessor: return { cause: 'it has a getter or setter' };
    case SyntaxKind.IndexSignature: return { cause: 'it has an index signature' };
    default: return { cause: 'it has a call or construct signature' };
  }
}

export interface Refused {
  cause?: string;
  /** The file of the declaration that was refused, also when it is that of the target. */
  path?: string;
  unreadable?: boolean;
}

/** The record types read in one function, so that two uses of one declaration give one object. */
export type ReadTypes = Map<Node, RecordType | Refused>;

/** The record type that a type node gives (rules 1 to 3), or why it gives none. */
export async function readRecordType(
  node: TypeNode, checker: Checker, known: Known, readable: ProjectTarget['readable'], read: ReadTypes = new Map(),
): Promise<RecordType | Refused> {
  return recordOf(await followType(node, checker, known, readable), checker, known, readable, read);
}

/** As readRecordType, for a type that is already followed, so that no name is asked for twice. */
export async function recordOf(
  end: Followed | undefined, checker: Checker, known: Known, readable: ProjectTarget['readable'], read: ReadTypes,
): Promise<RecordType | Refused> {
  if (!end || end.kind === 'value' || end.kind === 'array') return {};
  if (end.kind === 'refused') return { cause: end.cause };
  if (end.kind === 'unreadable') return { path: end.path, unreadable: true };
  const { declaration } = end;
  let found = read.get(declaration);
  if (!found) {
    found = await readMembers(declaration, checker, known, readable);
    read.set(declaration, found);
  }
  return found;
}

async function readMembers(
  declaration: TypeLiteralNode | InterfaceDeclaration, checker: Checker, known: Known, readable: ProjectTarget['readable'],
): Promise<RecordType | Refused> {
  const path = declaration.getSourceFile().fileName;
  const members = new Map<string, Member>();
  let property = false;
  for (const member of declaration.members) {
    const named = memberName(member);
    if ('cause' in named) return { cause: named.cause, path };
    if (member.kind === SyntaxKind.MethodSignature) {
      members.set(named.name, { kind: 'method' });
      continue;
    }
    property = true;
    const { type, postfixToken, modifiers } = member as PropertySignatureDeclaration;
    const written = type && await followType(type, checker, known, readable);
    members.set(named.name, postfixToken?.kind === SyntaxKind.QuestionToken ? { kind: 'optional' }

      : written?.kind === 'value' && (!written.literals || written.literals.length <= MAX_LITERALS)
        ? { kind: 'value', type: written.type, ...(written.literals && { literals: written.literals }),
          ...(written.nullable && { nullable: written.nullable }), readonly: [...modifiers ?? []].some((m) => m.kind === SyntaxKind.ReadonlyKeyword) }
        : { kind: 'other' });
  }
  // TypeScript accepts the value 1n for a type without a property.
  return property ? { declaration, members } : { cause: 'it is a type without a property', path };
}

// Two declarations of a field agree only with one type and one domain.
const typeOf = (member: Member) => (member.kind === 'value' ? domainType(member.type, member.literals, member.nullable) : member.kind);

// The types of a field that every function could use before there were strings and `null`. Each other value
// type was one kind then.
const plainTypeOf = (member: Member) =>
  (member.kind !== 'value' ? member.kind : member.type === 'string' || member.nullable ? 'other' : member.type);

/**
 * The same declaration, or equal names and plain types. `readonly` is no difference. `differs` gets each field
 * whose full types differ, which the caller refuses when the field is used: nothing else reads its value.
 */
export function sameRecordType(a: RecordType, b: RecordType, differs: (name: string) => void): boolean {
  return a === b || (a.members.size === b.members.size && [...a.members].every(([name, member]) => {
    const other = b.members.get(name);
    if (other === undefined || plainTypeOf(member) !== plainTypeOf(other)) return false;
    if (typeOf(member) !== typeOf(other)) differs(name);
    return true;
  }));
}

/**
 * The modeled fields of a target, ordered as UTF-16 text, the record types that disagree about one of them, and
 * for each field what the first record type with it was declared at. `declared` has the record types of the
 * parameters and then of the variables, each with what a rejection points at. `reported` has the fields of a
 * type that already have a rejection.
 */
export function modeledFields<At>(
  names: ReadonlySet<string>,
  declared: readonly { type: RecordType; at: At }[],
  reported: ReadonlyMap<RecordType, ReadonlySet<string>>,
): { fields: Field[]; conflicts: { at: At; message: string }[]; declaredAt: ReadonlyMap<string, At> } {
  // Each record type once, at its first use. Thousands of parameters and variables can share one declaration
  // with thousands of members, so the work is that of the declarations, not the one number times the other.
  const types = new Map<RecordType, At>();
  for (const { type, at } of declared) if (!types.has(type)) types.set(type, at);
  const first = new Map<string, Field>();
  const declaredAt = new Map<string, At>();
  for (const [type, at] of types) {
    for (const [name, member] of type.members) {
      if (member.kind !== 'value' || !names.has(name) || first.has(name)) continue;
      const { type: base, literals, nullable } = member;
      first.set(name, { name, type: base, ...(literals && { literals }), ...(nullable && { nullable }) });
      declaredAt.set(name, at);
    }
  }
  const conflicts: { at: At; name: string; message: string }[] = [];
  for (const [type, at] of types) {
    for (const [name, member] of type.members) {
      const field = first.get(name);
      if (!field || typeOf(member) === domainType(field.type, field.literals, field.nullable) || reported.get(type)?.has(name)) continue;
      const found = `${field.literals ? 'a literal union' : field.type}${field.nullable ? ` or ${field.nullable.join(' or ')}` : ''}`;
      const what = member.kind === 'value' || member.kind === 'other' ? `of another type than ${found}`
        : member.kind === 'method' ? 'a method' : 'optional';
      conflicts.push({ at, name, message: `the field ${name} is ${found} in one record type and ${what} in this one` });
    }
  }
  // sort() compares UTF-16 units, as the design asks. No two entries of `first` have one name.
  const fields = [...first.keys()].sort().map((name) => first.get(name)!);
  return {
    fields,
    // By field, and within one field in the order of the record types: the sort keeps that order.
    conflicts: conflicts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(({ at, message }) => ({ at, message })),
    declaredAt,
  };
}

export interface ArrayType {
  element: ValueType;
  literals?: readonly string[];
  nullable?: readonly Nullish[];
  /** Of a tuple. */
  length?: number;
}

/**
 * What a followed array or tuple type gives (M6 design "Types"), or why it is refused. `isLibrary` says whether
 * a file is one of the library files of the compiler: only their `Array` and `ReadonlyArray` count.
 */
export async function readArrayType(
  end: Extract<Followed, { kind: 'array' }>, checker: Checker, known: Known, readable: ProjectTarget['readable'],
  isLibrary: (path: string) => Promise<boolean>,
): Promise<ArrayType | Refused> {
  if (!(await Promise.all(end.paths.map(isLibrary))).every(Boolean)) return { cause: 'Array and ReadonlyArray count only as those of the library' };
  let { node } = end;
  if (node.kind === SyntaxKind.TypeOperator) node = (node as TypeOperatorNode).type;
  let elements: readonly TypeNode[];
  let length: number | undefined;
  if (node.kind === SyntaxKind.TupleType) {
    elements = [...(node as TupleTypeNode).elements];
    length = elements.length;
  } else {
    elements = [node.kind === SyntaxKind.ArrayType ? (node as ArrayTypeNode).elementType : (node as TypeReferenceNode).typeArguments![0]!];
  }
  const TUPLE = 'a tuple needs one or more members of one type, none optional, a rest member or named';
  let element: Extract<Followed, { kind: 'value' }> | undefined;
  for (const part of elements) {
    if (part.kind === SyntaxKind.OptionalType || part.kind === SyntaxKind.RestType || part.kind === SyntaxKind.NamedTupleMember) {
      return { cause: TUPLE };
    }
    const found = await followType(part, checker, known, readable);
    if (found?.kind === 'unreadable') return { path: found.path, unreadable: true };
    if (found?.kind === 'members') return { cause: 'an array of records is not supported' };
    if (found?.kind === 'array') return { cause: 'an array of arrays is not supported' };
    if (found?.kind !== 'value') return { cause: found?.cause ?? 'the elements must be bigint, boolean, number or string' };
    if (element !== undefined && domainType(element.type, element.literals, element.nullable) !==
        domainType(found.type, found.literals, found.nullable)) return { cause: TUPLE };
    element = found;
  }
  if (element === undefined) return { cause: TUPLE };
  const { type, literals, nullable } = element;
  return { element: type, ...(literals && { literals }), ...(nullable && { nullable }), ...(length !== undefined && { length }) };
}

export interface RecordArrayType { element: RecordType; /** Of a tuple. */ length?: number }

/**
 * What a followed array or tuple of records gives (M6 design "Arrays of records"). Kept separate from
 * readArrayType so callers that have not entered the records group continue to refuse these types.
 */
export async function readRecordArrayType(
  end: Extract<Followed, { kind: 'array' }>, checker: Checker, known: Known, readable: ProjectTarget['readable'],
  isLibrary: (path: string) => Promise<boolean>, read: ReadTypes = new Map(),
): Promise<RecordArrayType | Refused> {
  if (!(await Promise.all(end.paths.map(isLibrary))).every(Boolean)) return { cause: 'Array and ReadonlyArray count only as those of the library' };
  let { node } = end;
  if (node.kind === SyntaxKind.TypeOperator) node = (node as TypeOperatorNode).type;
  let elements: readonly TypeNode[];
  let length: number | undefined;
  if (node.kind === SyntaxKind.TupleType) {
    elements = [...(node as TupleTypeNode).elements];
    length = elements.length;
  } else {
    elements = [node.kind === SyntaxKind.ArrayType ? (node as ArrayTypeNode).elementType : (node as TypeReferenceNode).typeArguments![0]!];
  }
  const TUPLE = 'a tuple needs one or more members of one record type, none optional, a rest member or named';
  let element: RecordType | undefined;
  for (const part of elements) {
    if (part.kind === SyntaxKind.OptionalType || part.kind === SyntaxKind.RestType || part.kind === SyntaxKind.NamedTupleMember) {
      return { cause: TUPLE };
    }
    const found = await followType(part, checker, known, readable);
    if (found?.kind === 'unreadable') return { path: found.path, unreadable: true };
    if (!found) return { cause: 'array elements must be record types' };
    if (found.kind === 'array') return { cause: 'an array of arrays is not supported' };
    if (found.kind === 'refused') return { cause: found.cause ?? 'array elements must be record types' };
    if (found.kind !== 'members') return { cause: 'array elements must be record types' };
    const record = await recordOf(found, checker, known, readable, read);
    if (!('members' in record)) return 'cause' in record ? record : { cause: 'array elements must be record types' };
    if (element !== undefined && !sameRecordRepresentation(element, record)) return { cause: TUPLE };
    element = record;
  }
  return element === undefined ? { cause: TUPLE } : { element, ...(length !== undefined && { length }) };
}

function sameRecordRepresentation(a: RecordType, b: RecordType): boolean {
  return a === b || (a.members.size === b.members.size && [...a.members].every(([name, member]) => {
    const other = b.members.get(name);
    return other !== undefined && typeOf(member) === typeOf(other);
  }));
}
