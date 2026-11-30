import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ANDROID_APP } from "@/lib/app-release";

const pub = join(__dirname, "../public");
const apk = readFileSync(join(pub, "downloads", ANDROID_APP.fileName));

describe("Android app download", () => {
  it("matches the published size and checksum", () => {
    expect(apk.length).toBe(ANDROID_APP.bytes);
    expect(createHash("sha256").update(apk).digest("hex")).toBe(ANDROID_APP.sha256);
  });

  it("is a ZIP/APK file and its URL points at it", () => {
    expect(apk.subarray(0, 2).toString()).toBe("PK");
    expect(ANDROID_APP.url).toBe(`/downloads/${ANDROID_APP.fileName}?v=${ANDROID_APP.version}`);
  });

  it("is declared in assetlinks.json so Android opens it full screen", () => {
    const [link] = JSON.parse(readFileSync(join(pub, ".well-known/assetlinks.json"), "utf8"));
    expect(link.target.package_name).toBe("online.gobert.app");
    expect(link.target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });
});
