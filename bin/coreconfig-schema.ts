import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@sinclair/typebox';
import type { TSchema } from '@sinclair/typebox';
import * as xmljs from '@tak-ps/xml-js';

/**
 * Generate src/CoreConfigType.ts from a TAK Server CoreConfig.xsd, or check that it still matches one
 *
 * tsx bin/coreconfig-schema.ts generate <CoreConfig.xsd>
 * tsx bin/coreconfig-schema.ts check <CoreConfig.xsd>
 */

interface XsdNode {
    type?: string;
    name?: string;
    attributes?: Record<string, string>;
    elements?: XsdNode[];
}

interface Built {
    code: string;
    schema: TSchema;
}

interface Child {
    name: string;
    el: XsdNode;
    many: boolean;
    required: boolean;
}

interface JsonSchema {
    type?: string;
    const?: unknown;
    default?: unknown;
    required?: string[];
    properties?: Record<string, JsonSchema>;
    items?: JsonSchema;
    anyOf?: JsonSchema[];
}

type Kind = 'Integer' | 'Number' | 'Boolean' | 'String';

const SCHEMA_PATH = path.resolve(import.meta.dirname, '../src/CoreConfigType.ts');

const PRIMITIVES: Record<string, Kind> = {
    int: 'Integer',
    long: 'Integer',
    double: 'Number',
    boolean: 'Boolean',
    string: 'String'
};

// xml-js returns a lone element as an object, which CoreConfig.ts relies on for these
const UNIONS: Record<string, string> = {
    '/network/input': 'NetworkInput',
    '/network/datafeed': 'NetworkDatafeed',
    '/network/connector': 'NetworkConnector'
};

const CONST_NAMES: Record<string, string> = {
    buffer: 'Buff'
};

const [mode, xsdPath] = process.argv.slice(2);

if (!['generate', 'check'].includes(mode) || !xsdPath) {
    console.error('usage: tsx bin/coreconfig-schema.ts <generate|check> <CoreConfig.xsd>');
    process.exit(2);
}

const xsd = (xmljs.xml2js(fs.readFileSync(xsdPath, 'utf-8'), { compact: false }) as XsdNode)
    .elements!.find((node) => node.type === 'element')!;

const globalElements = byName('element');
const complexTypes = byName('complexType');
const simpleTypes = byName('simpleType');

const unionConsts: string[] = [];
const generated = buildRoot();

if (mode === 'generate') {
    fs.writeFileSync(SCHEMA_PATH, generated.code);
    console.log(`ok - wrote ${path.relative(process.cwd(), SCHEMA_PATH)}`);
} else {
    const current = (await import(SCHEMA_PATH)).default as TSchema;
    const differences = compare('', plain(generated.schema), plain(current), false);

    if (differences.length) {
        for (const difference of differences) console.error(`not ok - ${difference}`);
        console.error(`not ok - ${differences.length} differences between ${xsdPath} and src/CoreConfigType.ts`);
        process.exit(1);
    }

    console.log(`ok - src/CoreConfigType.ts matches ${xsdPath}`);
}

function tag(node: XsdNode): string {
    return (node.name || '').replace(/^xs:/, '');
}

function local(name: string): string {
    return name.split(':').pop()!;
}

function children(node: XsdNode, name?: string): XsdNode[] {
    return (node.elements || []).filter((child) => child.type === 'element' && (!name || tag(child) === name));
}

function attr(node: XsdNode, name: string, fallback?: string): string | undefined {
    return node.attributes?.[name] ?? fallback;
}

function byName(name: string): Map<string, XsdNode> {
    return new Map(children(xsd, name).map((node) => [attr(node, 'name')!, node]));
}

function key(name: string): string {
    return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}

function simpleKind(type?: string, inline?: XsdNode): { kind: Kind; values?: string[] } {
    const simpleType = inline || (type && !type.startsWith('xs:') ? simpleTypes.get(local(type)) : undefined);

    if (simpleType) {
        const restriction = children(simpleType, 'restriction')[0];
        const values = children(restriction, 'enumeration').map((value) => attr(value, 'value')!);

        return { kind: simpleKind(attr(restriction, 'base')).kind, values: values.length ? values : undefined };
    }

    const kind = PRIMITIVES[local(type || 'xs:string')];
    if (!kind) throw new Error(`Unsupported XSD type ${type}`);

    return { kind };
}

function simple(type: string | undefined, inline: XsdNode | undefined, fallback: string | undefined): Built {
    const { kind, values } = simpleKind(type, inline);

    let literal: string | undefined;
    let value: string | number | boolean | undefined;

    if (fallback !== undefined) {
        if (kind === 'Boolean') {
            literal = fallback.trim();
            value = literal === 'true';
        } else if (kind === 'String') {
            literal = JSON.stringify(fallback);
            value = fallback;
        } else {
            literal = kind === 'Integer' ? String(Number(fallback)) : fallback;
            value = Number(fallback);
        }
    }

    const optionsCode = literal === undefined ? '' : `{ default: ${literal} }`;
    const options = value === undefined ? {} : { default: value };

    if (values) {
        return {
            code: `Type.Union([${values.map((entry) => `Type.Literal(${JSON.stringify(entry)})`).join(', ')}]${optionsCode ? `, ${optionsCode}` : ''})`,
            schema: Type.Union(values.map((entry) => Type.Literal(entry)), options)
        };
    }

    return { code: `Type.${kind}(${optionsCode})`, schema: Type[kind](options) };
}

function optional(built: Built): Built {
    return { code: `Type.Optional(${built.code})`, schema: Type.Optional(built.schema) };
}

function resolve(el: XsdNode): { complex?: XsdNode; typeName?: string; simpleType?: string; inline?: XsdNode } {
    const ref = attr(el, 'ref');
    if (ref) el = globalElements.get(local(ref))!;

    const inlineComplex = children(el, 'complexType')[0];
    if (inlineComplex) return { complex: inlineComplex };

    const type = attr(el, 'type');
    if (type && complexTypes.has(local(type))) return { complex: complexTypes.get(local(type)), typeName: local(type) };

    return { simpleType: type, inline: children(el, 'simpleType')[0] };
}

function collect(complex: XsdNode): { attrs: XsdNode[]; kids: Child[]; text: boolean } {
    const attrs: XsdNode[] = [];
    const kids: Child[] = [];
    let text = attr(complex, 'mixed') === 'true';

    const walk = (node: XsdNode, many: boolean, opt: boolean) => {
        for (const child of children(node)) {
            const name = tag(child);
            const repeats = attr(child, 'maxOccurs', '1') !== '1';
            const skippable = attr(child, 'minOccurs', '1') === '0';

            if (name === 'attribute') {
                attrs.push(child);
            } else if (name === 'element') {
                kids.push({
                    name: attr(child, 'name') || local(attr(child, 'ref')!),
                    el: child,
                    many: many || repeats,
                    required: !opt && !skippable
                });
            } else if (['sequence', 'all', 'choice'].includes(name)) {
                walk(child, many || repeats, opt || name === 'choice' || skippable);
            } else if (['complexContent', 'simpleContent'].includes(name)) {
                if (name === 'simpleContent') text = true;
                walk(child, many, opt);
            } else if (['extension', 'restriction'].includes(name)) {
                const base = complexTypes.get(local(attr(child, 'base')!));

                if (base) {
                    const inherited = collect(base);
                    attrs.push(...inherited.attrs);
                    kids.push(...inherited.kids);
                    text = text || inherited.text;
                }

                walk(child, many, opt);
            } else if (name !== 'annotation') {
                throw new Error(`Unsupported XSD construct xs:${name}`);
            }
        }
    };

    walk(complex, false, false);

    return { attrs, kids, text };
}

function attribute(node: XsdNode): { name: string; built: Built; required: boolean } {
    const built = simple(attr(node, 'type'), children(node, 'simpleType')[0], attr(node, 'default'));
    const required = attr(node, 'use') === 'required';

    return { name: attr(node, 'name')!, built: required ? built : optional(built), required };
}

function object(complex: XsdNode, at: string, depth: number, stack: string[]): Built {
    const { attrs, kids, text } = collect(complex);
    const indent = '    '.repeat(depth);
    const lines: string[] = [];
    const properties: Record<string, TSchema> = {};

    if (attrs.length) {
        const attrLines: string[] = [];
        const attrProperties: Record<string, TSchema> = {};
        let anyRequired = false;

        for (const node of attrs) {
            const { name, built, required } = attribute(node);
            anyRequired = anyRequired || required;
            attrLines.push(`${indent}        ${key(name)}: ${built.code},`);
            attrProperties[name] = built.schema;
        }

        let built: Built = {
            code: `Type.Object({\n${attrLines.join('\n')}\n${indent}    })`,
            schema: Type.Object(attrProperties)
        };

        if (!anyRequired) built = optional(built);

        lines.push(`${indent}    _attributes: ${built.code},`);
        properties._attributes = built.schema;
    }

    for (const kid of kids) {
        const kidPath = `${at}/${kid.name}`;
        const resolved = resolve(kid.el);
        let built: Built;

        if (!resolved.complex) {
            const value = simple(resolved.simpleType, resolved.inline, attr(kid.el, 'default'));

            built = {
                code: `Type.Object({\n${indent}        _text: ${value.code}\n${indent}    })`,
                schema: Type.Object({ _text: value.schema })
            };
        } else {
            if (resolved.typeName && stack.includes(resolved.typeName)) {
                throw new Error(`Recursive XSD type ${resolved.typeName} at ${kidPath}`);
            }

            built = object(resolved.complex, kidPath, depth + 1, resolved.typeName ? [...stack, resolved.typeName] : stack);
        }

        if (UNIONS[kidPath]) {
            const name = UNIONS[kidPath];
            const shared = object(resolved.complex!, kidPath, 0, stack);

            unionConsts.push(`const ${name} = ${shared.code}`);
            built = {
                code: `Type.Union([${name}, Type.Array(${name})])`,
                schema: Type.Union([shared.schema, Type.Array(shared.schema)])
            };
        } else if (kid.many) {
            built = { code: `Type.Array(${built.code})`, schema: Type.Array(built.schema) };
        }

        if (!kid.required) built = optional(built);

        lines.push(`${indent}    ${key(kid.name)}: ${built.code},`);
        properties[kid.name] = built.schema;
    }

    if (text) {
        lines.push(`${indent}    _text: Type.Optional(Type.String()),`);
        properties._text = Type.Optional(Type.String());
    }

    if (lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, '');

    return { code: `Type.Object({\n${lines.join('\n')}\n${indent}})`, schema: Type.Object(properties) };
}

function buildRoot(): Built {
    const { attrs, kids } = collect(resolve(globalElements.get('Configuration')!).complex!);

    const consts: string[] = [];
    const rootLines: string[] = [];
    const rootProperties: Record<string, TSchema> = {};

    // The namespace declaration is not in the XSD but xml-js reports it as an attribute
    const attrLines = ['            xmlns: Type.Optional(Type.String()),'];
    const attrProperties: Record<string, TSchema> = { xmlns: Type.Optional(Type.String()) };

    for (const node of attrs) {
        const { name, built } = attribute(node);
        attrLines.push(`            ${key(name)}: ${built.code},`);
        attrProperties[name] = built.schema;
    }

    attrLines[attrLines.length - 1] = attrLines[attrLines.length - 1].replace(/,$/, '');
    rootProperties._attributes = Type.Optional(Type.Object(attrProperties));

    for (const kid of kids) {
        const resolved = resolve(kid.el);
        const name = CONST_NAMES[kid.name] || kid.name[0].toUpperCase() + kid.name.slice(1);
        const built = object(resolved.complex!, `/${kid.name}`, 0, resolved.typeName ? [resolved.typeName] : []);

        consts.push(`const ${name} = ${built.code}`);

        let slot: Built = { code: name, schema: built.schema };
        if (kid.many) slot = { code: `Type.Array(${slot.code})`, schema: Type.Array(slot.schema) };
        if (!kid.required) slot = optional(slot);

        rootLines.push(`        ${key(kid.name)}: ${slot.code},`);
        rootProperties[kid.name] = slot.schema;
    }

    rootLines[rootLines.length - 1] = rootLines[rootLines.length - 1].replace(/,$/, '');

    const code = [
        'import { Type } from \'@sinclair/typebox\';',
        '',
        [...unionConsts, ...consts].join('\n\n'),
        '',
        'export default Type.Object({',
        '    Configuration: Type.Object({',
        '        _attributes: Type.Optional(Type.Object({',
        attrLines.join('\n'),
        '        })),',
        rootLines.join('\n'),
        '    })',
        '});',
        ''
    ].join('\n');

    return { code, schema: Type.Object({ Configuration: Type.Object(rootProperties) }) };
}

function plain(schema: TSchema): JsonSchema {
    return JSON.parse(JSON.stringify(schema)) as JsonSchema;
}

function shape(schema: JsonSchema): string {
    if (schema.anyOf) return `one of ${schema.anyOf.map(shape).join(' | ')}`;
    if (schema.const !== undefined) return JSON.stringify(schema.const);

    return schema.type || 'any';
}

function compare(at: string, expected: JsonSchema, actual: JsonSchema, inAttributes: boolean): string[] {
    const where = at || '/';

    if (expected.anyOf || actual.anyOf) {
        if (!expected.anyOf || !actual.anyOf || expected.anyOf.length !== actual.anyOf.length) {
            return [`${where}: XSD is ${shape(expected)}, schema is ${shape(actual)}`];
        }

        const differences = expected.anyOf.flatMap((entry, i) => compare(at, entry, actual.anyOf![i], inAttributes));
        if (!differences.length && expected.default !== actual.default) {
            differences.push(`${where}: XSD default ${JSON.stringify(expected.default)}, schema default ${JSON.stringify(actual.default)}`);
        }

        return differences;
    }

    if (expected.type !== actual.type || expected.const !== actual.const) {
        return [`${where}: XSD is ${shape(expected)}, schema is ${shape(actual)}`];
    }

    if (expected.type === 'array') {
        return compare(at, expected.items || {}, actual.items || {}, inAttributes);
    }

    if (expected.type !== 'object') {
        return expected.default === actual.default
            ? []
            : [`${where}: XSD default ${JSON.stringify(expected.default)}, schema default ${JSON.stringify(actual.default)}`];
    }

    const differences: string[] = [];
    const expectedProps = expected.properties || {};
    const actualProps = actual.properties || {};
    const expectedRequired = new Set(expected.required || []);
    const actualRequired = new Set(actual.required || []);

    for (const name of new Set([...Object.keys(expectedProps), ...Object.keys(actualProps)])) {
        const childPath = name === '_attributes' ? at : `${at}/${inAttributes ? '@' : ''}${name}`;
        const label = name === '_attributes' ? `${where} attributes` : childPath;

        if (!(name in actualProps)) {
            differences.push(`${label}: in the XSD, not in the schema`);
        } else if (!(name in expectedProps)) {
            differences.push(`${label}: in the schema, not in the XSD`);
        } else {
            if (expectedRequired.has(name) !== actualRequired.has(name)) {
                differences.push(`${label}: ${expectedRequired.has(name) ? 'required' : 'optional'} in the XSD, ${actualRequired.has(name) ? 'required' : 'optional'} in the schema`);
            }

            differences.push(...compare(childPath, expectedProps[name], actualProps[name], name === '_attributes'));
        }
    }

    return differences;
}
