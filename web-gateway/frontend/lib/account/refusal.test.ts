import { describe, expect, it } from "vitest";
import { refusalMessage } from "@/lib/account/refusal";

const answered = (detail: unknown) => ({ response: { data: { detail } } });

describe("refusalMessage", () => {
  it("uses a string detail as it is", () => {
    expect(refusalMessage(answered("Try again in 30 seconds."), "x")).toBe("Try again in 30 seconds.");
  });

  it("turns a 422's list of field errors into one sentence, never the list itself", () => {
    const detail = [
      { type: "name_length", loc: ["body", "name"], msg: "name must be 1 to 100 characters", input: "N" },
    ];
    expect(refusalMessage(answered(detail), "x")).toBe("Name must be 1 to 100 characters.");
  });

  it("names the field when the rule's own words do not", () => {
    const detail = [{ loc: ["body", "organization"], msg: "must not contain control characters" }];
    expect(refusalMessage(answered(detail), "x")).toBe("Organization: must not contain control characters.");
  });

  it("reads the message of a { code, message } detail", () => {
    expect(refusalMessage(answered({ code: "c", message: "Nope." }), "x")).toBe("Nope.");
  });

  it("falls back when there is no usable detail", () => {
    for (const e of [new Error("boom"), answered(undefined), answered([]), answered([{ loc: ["body"] }]), null]) {
      expect(refusalMessage(e, "Update failed.")).toBe("Update failed.");
    }
  });
});
