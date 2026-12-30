// Keeps the core free of the CLI, the Dashboard, HTTP and databases: checks what each file in
// src/ imports. A new module or package must be added here on purpose. Global functions such
// as fetch() need no import, so this does not see them.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/** The modules that each module may use besides itself. index.ts may use all of them. */
const MAY_USE: Record<string, string[]> = {
  core: [],
  agents: ["core"],
  results: ["core"],
  storage: ["core"],
  application: ["core", "storage", "agents"],
};
const PACKAGES = ["zod"];
/** The only files that may use modules of Node.js, and which ones. */
const NODE_IMPORTS: Record<string, string[]> = {
  "agents/agent-loader.ts": ["node:fs/promises", "node:path"],
};

const src = fileURLToPath(new URL("../../src", import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts"))
  .map((file) => file.replaceAll("\\", "/"));

/** The files in src/ and the packages that one file imports, types included. */
const imports = new Map(files.map((file) => {
  const text = readFileSync(join(src, file), "utf8");
  const found = text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g);
  return [file, [...found].map((match) => match[1]!).map((name) =>
    name.startsWith(".") ? join(dirname(file), name).replaceAll("\\", "/") : name)];
}));

test("there are source files, and every import of a file is found", () => {
  assert.ok(files.length > 5);
  for (const [file, names] of imports) {
    if (file === "index.ts") assert.ok(names.length > 5);
    const allowed = [...PACKAGES, ...files, ...(NODE_IMPORTS[file] ?? [])];
    for (const name of names) {
      assert.ok(allowed.includes(name), `${file} uses ${name}`);
    }
  }
});

test("each module uses only the modules that it may use", () => {
  for (const [file, names] of imports) {
    if (file === "index.ts") continue;
    const module = file.split("/")[0]!;
    assert.ok(module in MAY_USE, `${module} has no rule in MAY_USE`);
    for (const name of names.filter((name) => files.includes(name))) {
      const used = name.split("/")[0]!;
      assert.ok(used === module || MAY_USE[module]!.includes(used), `${file} uses ${name}`);
    }
  }
});

test("no files import each other in a circle", () => {
  const done = new Set<string>();
  const visit = (file: string, way: string[]) => {
    assert.ok(!way.includes(file), `circle: ${[...way, file].join(" -> ")}`);
    if (done.has(file)) return;
    for (const name of imports.get(file) ?? []) visit(name, [...way, file]);
    done.add(file);
  };
  for (const file of files) visit(file, []);
});
