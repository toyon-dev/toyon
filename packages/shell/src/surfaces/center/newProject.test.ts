import { describe, expect, test } from "bun:test";
import { baseName, emailOk, freeName, nothingYet, UNNAMED, whyNot } from "./newProject.ts";

const create = { mode: "create" as const, name: "" };
const empty = { draft: "", attached: false };

describe("baseName", () => {
  test("a described project is named by its first telling words", () => {
    expect(baseName(create, { draft: "a recipe app for my family", attached: false }, null)).toEqual({
      name: "recipe-app",
      typed: false,
    });
  });

  test("a typed name is the person's, whatever the box says", () => {
    expect(baseName({ ...create, name: " mine " }, { draft: "a recipe app", attached: false }, null)).toEqual({
      name: "mine",
      typed: true,
    });
  });

  test("a box holding something that names nothing still makes a project", () => {
    expect(baseName(create, { draft: "", attached: true }, null).name).toBe(UNNAMED);
    expect(baseName(create, { draft: "please make me a", attached: false }, null).name).toBe(UNNAMED);
    expect(baseName(create, empty, null).name).toBe("");
  });

  test("a clone takes its repository's name, and a folder made the project keeps its own", () => {
    expect(baseName({ mode: "clone", name: "" }, { draft: "add dark mode", attached: false }, "toyon").name).toBe(
      "toyon",
    );
    expect(baseName({ mode: "clone", name: "fork" }, empty, "toyon")).toEqual({ name: "fork", typed: true });
    expect(baseName({ mode: "init", name: "My App" }, empty, null)).toEqual({ name: "My App", typed: true });
  });
});

describe("freeName", () => {
  const there =
    (...names: string[]) =>
    (n: string) =>
      names.includes(n) ? true : undefined;

  test("a worked-out name steps past the folders already there", () => {
    expect(freeName({ name: "recipe-app", typed: false }, there())).toBe("recipe-app");
    expect(freeName({ name: "recipe-app", typed: false }, there("recipe-app"))).toBe("recipe-app-2");
    expect(freeName({ name: "recipe-app", typed: false }, there("recipe-app", "recipe-app-2"))).toBe("recipe-app-3");
  });

  test("a typed name is never changed, and nothing names nothing", () => {
    expect(freeName({ name: "mine", typed: true }, there("mine"))).toBe("mine");
    expect(freeName({ name: "", typed: false }, there())).toBe("");
  });
});

describe("whyNot", () => {
  const ok = {
    page: { mode: "create" as const, phase: "editing" as const },
    name: "recipe-app",
    typed: false,
    taken: false,
    existing: false,
    where: "Projects",
    email: "",
  };

  test("a named project with nothing else wrong can be made, name and email blank or not", () => {
    expect(whyNot(ok)).toBeNull();
    expect(whyNot({ ...ok, email: "a@b" })).toBeNull();
  });

  test("an empty box with no name typed has nothing to make, and that is not a refusal", () => {
    expect(nothingYet({ mode: "create" }, "")).toBe(true);
    expect(nothingYet({ mode: "create" }, "recipe-app")).toBe(false);
  });

  test("a clone or a folder made the project is something to make with the box empty", () => {
    expect(nothingYet({ mode: "clone" }, "")).toBe(false);
    expect(nothingYet({ mode: "init" }, "")).toBe(false);
    expect(whyNot({ ...ok, name: "", page: { mode: "clone", phase: "editing" } })).toBe(
      "that address names no project",
    );
  });

  test("a typed name that is taken is refused; a worked-out one was already stepped past it", () => {
    expect(whyNot({ ...ok, typed: true, taken: true })).toBe("Projects already has a folder called recipe-app");
    expect(whyNot({ ...ok, taken: true })).toBeNull();
  });

  test("a name no folder can have, an email that is not one, a folder that is a project already", () => {
    expect(whyNot({ ...ok, name: "my app", typed: true })).toBe("a project name cannot contain spaces");
    expect(whyNot({ ...ok, email: "nope" })).toBe("that email is not an address");
    expect(whyNot({ ...ok, existing: true })).toContain("already a project");
  });

  test("nothing is said while the create is out", () => {
    expect(whyNot({ ...ok, name: "", page: { mode: "create", phase: "creating" } })).toBeNull();
  });

  test("emailOk takes a blank", () => {
    expect(emailOk("")).toBe(true);
    expect(emailOk(" a@b.c ")).toBe(true);
    expect(emailOk("a@")).toBe(false);
  });
});
