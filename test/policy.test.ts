import { describe, expect, it } from "vitest";
import type { PolicyConfig } from "../src/config/schema.js";
import { filterByScopes, globToRegExp, isToolAllowed } from "../src/security/policy.js";
import type { ToolDef } from "../src/spec/mapper.js";

function tool(name: string, method: ToolDef["method"] = "get"): Pick<ToolDef, "name" | "method"> {
  return { name, method };
}

function policy(overrides: Partial<PolicyConfig>): PolicyConfig {
  return { mode: "denylist", allow: [], deny: [], readOnly: false, ...overrides };
}

describe("globToRegExp", () => {
  it("matches * as a wildcard and escapes regex metacharacters", () => {
    expect(globToRegExp("get*").test("getPet")).toBe(true);
    expect(globToRegExp("get*").test("listPets")).toBe(false);
    expect(globToRegExp("a.b").test("a.b")).toBe(true);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
    expect(globToRegExp("*").test("anything")).toBe(true);
  });
});

describe("isToolAllowed", () => {
  it("denylist mode allows by default and denies matches", () => {
    const p = policy({ deny: ["delete*"] });
    expect(isToolAllowed(tool("listPets"), p)).toBe(true);
    expect(isToolAllowed(tool("deletePet"), p)).toBe(false);
  });

  it("allowlist mode requires a positive match", () => {
    const p = policy({ mode: "allowlist", allow: ["get*", "listPets"] });
    expect(isToolAllowed(tool("getPet"), p)).toBe(true);
    expect(isToolAllowed(tool("listPets"), p)).toBe(true);
    expect(isToolAllowed(tool("createPet"), p)).toBe(false);
  });

  it("deny wins over allow", () => {
    const p = policy({ mode: "allowlist", allow: ["*"], deny: ["deletePet"] });
    expect(isToolAllowed(tool("deletePet"), p)).toBe(false);
  });

  it("readOnly filters out mutating methods regardless of allowlist", () => {
    const p = policy({ mode: "allowlist", allow: ["*"], readOnly: true });
    expect(isToolAllowed(tool("listPets", "get"), p)).toBe(true);
    expect(isToolAllowed(tool("headPets", "head"), p)).toBe(true);
    expect(isToolAllowed(tool("createPet", "post"), p)).toBe(false);
    expect(isToolAllowed(tool("deletePet", "delete"), p)).toBe(false);
  });
});

describe("filterByScopes", () => {
  const tools = [tool("listPets"), tool("getPet"), tool("createPet", "post")] as ToolDef[];
  const scopeMap = { read: ["get*", "list*"], write: ["create*"] };

  it("grants the union of the caller's scopes", () => {
    expect(filterByScopes(tools, ["read"], scopeMap).map((t) => t.name)).toEqual([
      "listPets",
      "getPet",
    ]);
    expect(filterByScopes(tools, ["read", "write"], scopeMap)).toHaveLength(3);
  });

  it("grants nothing for unknown scopes", () => {
    expect(filterByScopes(tools, ["admin"], scopeMap)).toEqual([]);
  });

  it("treats Object.prototype key names as unknown scopes instead of crashing", () => {
    for (const scope of ["constructor", "toString", "hasOwnProperty"]) {
      expect(filterByScopes(tools, [scope], scopeMap)).toEqual([]);
    }
  });
});
