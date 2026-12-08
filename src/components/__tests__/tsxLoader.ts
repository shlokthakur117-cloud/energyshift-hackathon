import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type React from 'react';
import type { renderToStaticMarkup as RenderToStaticMarkupFn } from 'react-dom/server';
import ts from 'typescript';

const SRC_ROOT = path.resolve(process.cwd(), 'src');
const baseRequire = createRequire(import.meta.url);
const moduleCache = new Map<string, Record<string, unknown>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isComponent<P extends object>(
  value: unknown
): value is React.ComponentType<P> {
  return typeof value === 'function';
}

function resolveLocalPath(fromDir: string, specifier: string): string | null {
  const rawTarget = specifier.startsWith('@/')
    ? path.join(SRC_ROOT, specifier.slice(2))
    : specifier.startsWith('./') || specifier.startsWith('../')
      ? path.resolve(fromDir, specifier)
      : null;

  if (!rawTarget) return null;

  const candidates = [
    rawTarget,
    `${rawTarget}.tsx`,
    `${rawTarget}.ts`,
    `${rawTarget}.jsx`,
    `${rawTarget}.js`,
    path.join(rawTarget, 'index.tsx'),
    path.join(rawTarget, 'index.ts'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function loadLocalModule(filePath: string): Record<string, unknown> {
  const normalized = path.resolve(filePath);
  const cached = moduleCache.get(normalized);
  if (cached) return cached;

  const source = fs.readFileSync(normalized, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: normalized,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
  });

  const moduleExports: Record<string, unknown> = {};
  const moduleObj: { exports: unknown } = { exports: moduleExports };
  moduleCache.set(normalized, moduleExports);

  const dir = path.dirname(normalized);
  const localRequire = (specifier: string): unknown => {
    const resolvedLocal = resolveLocalPath(dir, specifier);
    if (resolvedLocal) {
      return loadLocalModule(resolvedLocal);
    }
    return baseRequire(specifier);
  };

  const wrappedFn: unknown = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`,
    { filename: normalized }
  );

  if (typeof wrappedFn === 'function') {
    wrappedFn(moduleExports, localRequire, moduleObj, normalized, dir);
  }

  const finalExports = isRecord(moduleObj.exports)
    ? moduleObj.exports
    : moduleExports;
  moduleCache.set(normalized, finalExports);
  return finalExports;
}

export function loadComponent<P extends object>(
  relativeFromTestsDir: string,
  exportName: string
): React.ComponentType<P> {
  const filePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    relativeFromTestsDir
  );
  const mod = loadLocalModule(filePath);
  const exported = mod[exportName];
  if (!isComponent<P>(exported)) {
    throw new Error(
      `Component export "${exportName}" not found in "${filePath}". Available: ${Object.keys(mod).join(', ')}`
    );
  }
  return exported;
}

function isCreateElementFn(
  value: unknown
): value is typeof React.createElement {
  return typeof value === 'function';
}

function isRenderToStaticMarkupFn(
  value: unknown
): value is typeof RenderToStaticMarkupFn {
  return typeof value === 'function';
}

export function getCjsReact(): {
  createElement: typeof React.createElement;
  renderToStaticMarkup: typeof RenderToStaticMarkupFn;
} {
  const reactMod: unknown = baseRequire('react');
  const reactDomServerMod: unknown = baseRequire('react-dom/server');

  if (!isRecord(reactMod) || !isCreateElementFn(reactMod.createElement)) {
    throw new Error('Failed to load CJS react.createElement');
  }
  if (
    !isRecord(reactDomServerMod) ||
    !isRenderToStaticMarkupFn(reactDomServerMod.renderToStaticMarkup)
  ) {
    throw new Error('Failed to load CJS react-dom/server.renderToStaticMarkup');
  }

  return {
    createElement: reactMod.createElement,
    renderToStaticMarkup: reactDomServerMod.renderToStaticMarkup,
  };
}
