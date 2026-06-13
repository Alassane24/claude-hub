import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seedApprovalConfig, DEFAULT_APPROVAL_CONFIG } from "../src/approval-defaults.js";

describe("seedApprovalConfig", () => {
  it("writes defaults once and does not overwrite", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-ac-"));
    const file = seedApprovalConfig(dir);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).alwaysRoute).toEqual(DEFAULT_APPROVAL_CONFIG.alwaysRoute);
    fs.writeFileSync(file, JSON.stringify({ alwaysRoute: ["Custom"], bashConsequential: [] }));
    seedApprovalConfig(dir); // must not clobber the user's edits
    expect(JSON.parse(fs.readFileSync(file, "utf8")).alwaysRoute).toEqual(["Custom"]);
  });
});
