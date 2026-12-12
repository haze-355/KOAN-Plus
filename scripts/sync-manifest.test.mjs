import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertManifestParity,
  assertFirefoxManifestParity,
  manifestParityDiff,
} from "./sync-manifest.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

describe("manifest parity", () => {
  it("keeps non-intentional development/production fields aligned", async () => {
    const development = JSON.parse(await readFile(join(projectRoot, "manifest.json"), "utf8"));
    const production = JSON.parse(await readFile(join(projectRoot, "public/manifest.json"), "utf8"));

    expect(manifestParityDiff(development, production)).toEqual([]);
    expect(() => assertManifestParity(development, production)).not.toThrow();
  });

  it("reports a shared field drift while ignoring documented differences", () => {
    const development = {
      manifest_version: 3,
      name: "KOAN Plus",
      version: "1.0.0",
      description: "development",
      action: { default_title: "dev" },
    };
    const production = {
      manifest_version: 3,
      name: "KOAN Plus",
      version: "1.0.0",
      description: "production",
      action: { default_title: "prod" },
    };

    expect(manifestParityDiff(development, production)).toEqual([]);
    expect(() => assertManifestParity(
      development,
      { ...production, name: "Drifted" },
    )).toThrow("name");
  });
});

it("keeps Firefox shared fields and permissions in sync while allowing browser-specific metadata", async () => {
  const chrome = JSON.parse(await readFile(join(projectRoot, "public/manifest.json"), "utf8"));
  const firefox = JSON.parse(await readFile(join(projectRoot, "public/manifest.firefox.json"), "utf8"));
  expect(() => assertFirefoxManifestParity(chrome, firefox)).not.toThrow();
  expect(() => assertFirefoxManifestParity(chrome, { ...firefox, host_permissions: [] })).toThrow("host_permissions");
  expect(() => assertFirefoxManifestParity(chrome, { ...firefox, permissions: chrome.permissions })).toThrow("permissions");
});

it.each(["manifest.json", "public/manifest.json", "public/manifest.firefox.json"])(
  "limits browser grants and content script matches in %s",
  async (file) => {
    const manifest = JSON.parse(await readFile(join(projectRoot, file), "utf8"));
    const allowedHosts = [
      "https://koan.osaka-u.ac.jp/*",
      "https://www.cle.osaka-u.ac.jp/*",
      "https://ou-idp.auth.osaka-u.ac.jp/*",
      "https://auth-mfa.auth.osaka-u.ac.jp/*",
    ];
    const allowedScriptMatches = [
      "https://koan.osaka-u.ac.jp/campusweb/campussquare.do*",
      "https://www.cle.osaka-u.ac.jp/*",
      "https://ou-idp.auth.osaka-u.ac.jp/idp/*",
      "https://auth-mfa.auth.osaka-u.ac.jp/*",
    ];
    const allowedPermissions = ["scripting", "storage", "tabs", "downloads", "downloads.ui"];

    for (const field of ["host_permissions", "optional_host_permissions"]) {
      for (const host of manifest[field] ?? []) expect(allowedHosts).toContain(host);
    }
    for (const field of ["permissions", "optional_permissions"]) {
      for (const permission of manifest[field] ?? []) expect(allowedPermissions).toContain(permission);
    }
    for (const script of manifest.content_scripts ?? []) {
      for (const match of script.matches) expect(allowedScriptMatches).toContain(match);
    }
    expect(manifest.externally_connectable).toBeUndefined();
  },
);
