import { afterEach, describe, expect, it } from "vitest";
import { extensionOwner } from "./extension-auth";
import { cronAuth } from "./cron-auth";

const req = (headers: Record<string, string> = {}) =>
  new Request("https://example.test/api", { headers });

afterEach(() => {
  delete process.env.EXTENSION_API_KEY;
  delete process.env.EXTENSION_USER_ID;
  delete process.env.CRON_SECRET;
  delete process.env.AUTOMATION_CRON_SECRET;
});

describe("extensionOwner", () => {
  it("fails closed when env is unset (no service-role fallback)", () => {
    expect(extensionOwner(req({ "x-api-key": "anything" }))).toBeNull();
    process.env.EXTENSION_API_KEY = "k";
    expect(extensionOwner(req({ "x-api-key": "k" }))).toBeNull();
  });
  it("returns bound user only for the dedicated header key", () => {
    process.env.EXTENSION_API_KEY = "dedicated";
    process.env.EXTENSION_USER_ID = "user-1";
    expect(extensionOwner(req({ "x-api-key": "dedicated" }))).toBe("user-1");
    expect(extensionOwner(req({ "x-api-key": "wrong" }))).toBeNull();
    expect(extensionOwner(req())).toBeNull();
  });
});

describe("cronAuth", () => {
  it("unconfigured / unauthorized / ok via both headers", () => {
    expect(cronAuth(req())).toBe("unconfigured");
    process.env.CRON_SECRET = "s3cret";
    expect(cronAuth(req({ "x-cron-secret": "nope" }))).toBe("unauthorized");
    expect(cronAuth(req({ "x-cron-secret": "s3cret" }))).toBe("ok");
    expect(cronAuth(req({ authorization: "Bearer s3cret" }))).toBe("ok");
  });
  it("falls back to AUTOMATION_CRON_SECRET", () => {
    process.env.AUTOMATION_CRON_SECRET = "legacy";
    expect(cronAuth(req({ authorization: "Bearer legacy" }))).toBe("ok");
  });
});
