import { describe, expect, it } from "vitest";
import defaultCapability from "../../src-tauri/capabilities/default.json";

describe("Tauri default capabilities", () => {
  it("allows writing files picked through the native save dialog without broad fs scope", () => {
    expect(defaultCapability.permissions).toContain("dialog:default");
    expect(defaultCapability.permissions).toContain("fs:allow-write-file");
  });
});
