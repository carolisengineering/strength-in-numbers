import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** A fixed string: `"…"`, `{"…"}`, a template with no interpolation (minor 721), `'…'` or `{'…'}` (minor 789). */
const FIXED =
  String.raw`(?:"[^"]*"|\{"[^"]*"\}|'[^']*'|\{'[^']*'\}|\{` + "`" + String.raw`(?:(?!\$\{)[^` + "`" + String.raw`])*` + "`" + String.raw`\})`;
const FIXED_NAME = new RegExp(String.raw`\bname=` + FIXED);
const FIXED_PREFIX = new RegExp(String.raw`\bidPrefix=` + FIXED);
/**
 * Minor 789: a `const` whose whole value is one fixed string (double or single quotes, or a template with no `$`),
 * optionally typed or `as const`. Anything else (a call, a ternary, a `+`) is not fixed.
 */
const FIXED_CONST = /\bconst\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*("[^"\n]*"|'[^'\n]*'|`[^`$]*`)\s*(?:as\s+const\s*)?(?:;|$)/gm;

/** The names of the fixed-string constants in `text`. */
function fixedConstants(text: string): Set<string> {
  return new Set([...text.matchAll(FIXED_CONST)].map((m) => m[1]!));
}

/** `attr=` given a fixed string, or (minor 789) given in braces a constant that holds one. */
function fixedAttribute(tag: string, attr: "name" | "idPrefix", fixed: RegExp, constants: Set<string>): string | null {
  const hit = fixed.exec(tag);
  if (hit) return hit[0];
  const named = new RegExp(String.raw`\b${attr}=\{\s*([A-Za-z_$][\w$]*)\s*\}`).exec(tag);
  return named && constants.has(named[1]!) ? named[0] : null;
}

/**
 * Minor 721: the components that build a Segmented's name from their `idPrefix` (checked below), so a fixed prefix
 * given to one of them is a fixed radio name.
 */
const NAME_FROM_PREFIX = ["TimerFields", "SetFields"];

/** Each fixed Segmented name in `text`, directly or through a listed component's prefix. */
function fixedNames(text: string): string[] {
  const found: string[] = [];
  const constants = fixedConstants(text);
  for (const tag of tagsOf(text, "Segmented")) {
    const hit = fixedAttribute(tag, "name", FIXED_NAME, constants);
    if (hit) found.push(hit);
  }
  for (const component of NAME_FROM_PREFIX) {
    for (const tag of tagsOf(text, component)) {
      const hit = fixedAttribute(tag, "idPrefix", FIXED_PREFIX, constants);
      if (hit) found.push(`<${component} ${hit}`);
    }
  }
  return found;
}

/** Each opening tag of `component`, up to its `/>`. */
function tagsOf(text: string, component: string): string[] {
  const tags: string[] = [];
  const start = new RegExp(`<${component}\\b`, "g");
  for (let m = start.exec(text); m; m = start.exec(text)) tags.push(text.slice(m.index, text.indexOf("/>", m.index)));
  return tags;
}

describe("minors 444, 493 — a Segmented's radio name is never a fixed string", () => {
  it("every <Segmented …> passes a name built from useId (or a prefix that is), so two mounted strips never share a group", () => {
    const fixed: string[] = [];
    for (const file of sources(SRC)) {
      for (const hit of fixedNames(readFileSync(file, "utf8"))) fixed.push(`${relative(SRC, file)}: ${hit}`);
    }
    expect(fixed).toEqual([]);
  });

  it("minor 721: each listed component still builds a Segmented name from its prefix", () => {
    const read = (path: string) => readFileSync(join(SRC, path), "utf8");
    expect(read("features/sectionTimer/TimerFieldGroup.tsx")).toContain("name={`${idPrefix}-");
    const setFields = read("features/workouts/SetFields.tsx");
    expect(setFields).toContain("`${props.idPrefix}-");
    expect(setFields).toContain("<Segmented name={id(");
  });

  it("minor 721: the samples", () => {
    for (const sample of ["<Segmented name={`fixed`} />", '<Segmented name={"fixed"} />', '<TimerFields idPrefix="section-timer" />']) {
      expect(fixedNames(sample), sample).toHaveLength(1);
    }
    for (const sample of ["<SetFields idPrefix={`edit-${set.id}`} />", "<TimerFields idPrefix={formId} />", "<Segmented name={id(\"weight-unit\")} />"]) {
      expect(fixedNames(sample), sample).toEqual([]);
    }
  });
});

describe("minor 789 — a fixed name in single quotes or in a constant", () => {
  it("minor 789: single quotes and a fixed constant are fixed names", () => {
    for (const sample of [
      "<Segmented name='fixed' />",
      "<Segmented name={'fixed'} />",
      'const NAME = "fixed";\n<Segmented name={NAME} />',
      "const NAME = 'fixed';\n<Segmented name={NAME} />",
      "const NAME = `fixed`;\n<TimerFields idPrefix={NAME} />",
    ]) {
      expect(fixedNames(sample), sample).toHaveLength(1);
    }
  });

  it("Review Focus 4: a constant that isn't a fixed string is not one", () => {
    for (const sample of [
      "const id = useId();\n<Segmented name={id} />",
      'const idPrefix = target.kind === "edit" ? `edit-${target.set.id}` : `add-${target.workoutExerciseId}`;\n<SetFields idPrefix={idPrefix} />',
      'const NAME = "a" + suffix;\n<Segmented name={NAME} />',
      "const NAME = `a-${suffix}`;\n<Segmented name={NAME} />",
    ]) {
      expect(fixedNames(sample), sample).toEqual([]);
    }
  });
});
