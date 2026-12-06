import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { parseModuleCatalog } from "@springfield/ham-radio-registry";

import {
  applyVerifiedAsset,
  compareSemver,
  configFromZip,
  formatCatalog,
  main,
  PER_RADIO_BETA_ASSET_PATTERN,
  parseArgs,
  parseBetaPerRadioAssetName,
  parseGithubRepo,
  parsePerRadioAssetName,
  isPlaceholderIntegrity,
  moduleTier,
  pruneGraduatedBetaEntries,
  selectHighestBetaAsset,
  selectHighestPerRadioAsset,
  sha256Integrity,
  syncCatalog,
  syncCatalogChannel,
  validateCatalog,
  verifyCommunityPins,
} from "./update-catalog.mjs";

globalThis.fetch = async (url) => {
  throw new Error(`tests must not call the network: ${url}`);
};

const schema = JSON.parse(readFileSync(new URL("../catalog.schema.json", import.meta.url), "utf8"));

test("parseGithubRepo reads the module repository from a release download URL", () => {
  assert.deepEqual(
    parseGithubRepo(
      "https://github.com/springfield-ham-radio/radio-module-kenwood/releases/download/v1.9.2/radio-module-kenwood-th-f6-1.9.2.zip",
    ),
    { owner: "springfield-ham-radio", repo: "radio-module-kenwood" },
  );
});

test("parseBetaPerRadioAssetName accepts beta per-radio assets", () => {
  assert.equal(
    parseBetaPerRadioAssetName(
      "radio-module-quansheng-uvk5-1.0.0-beta.1.zip",
      "quansheng-uvk5",
    ),
    "1.0.0-beta.1",
  );
  assert.equal(
    parseBetaPerRadioAssetName("radio-module-quansheng-uvk5-1.0.0.zip", "quansheng-uvk5"),
    undefined,
  );
  assert.equal(
    parseBetaPerRadioAssetName("radio-module-quansheng-uvk5-1.0.0-beta.1.zip", "baofeng-uv5r"),
    undefined,
  );
  for (const malformed of ["1.0.0-beta.0", "1.0.0-beta.01", "1.0.0-rc.1"]) {
    assert.equal(
      parseBetaPerRadioAssetName(`radio-module-quansheng-uvk5-${malformed}.zip`, "quansheng-uvk5"),
      undefined,
      malformed,
    );
  }
});

test("the beta asset pattern matches only a lowercase -beta.n", () => {
  const uppercase = "radio-module-quansheng-uvk5-1.0.0-BETA.2.zip";
  assert.doesNotMatch(uppercase, PER_RADIO_BETA_ASSET_PATTERN);
  assert.equal(parseBetaPerRadioAssetName(uppercase, "quansheng-uvk5"), undefined);
});

test("selectHighestBetaAsset ignores drafts and malformed beta versions", () => {
  const prerelease = (tagName, assetName, extra = {}) => ({
    tag_name: tagName,
    draft: false,
    prerelease: true,
    assets: [{ name: assetName, browser_download_url: `https://example.com/${assetName}` }],
    ...extra,
  });
  const releases = [
    prerelease("beta-quansheng-uvk5-1.0.0-beta.9", "radio-module-quansheng-uvk5-1.0.0-beta.9.zip", {
      draft: true,
    }),
    prerelease("beta-quansheng-uvk5-1.0.0-BETA.8", "radio-module-quansheng-uvk5-1.0.0-BETA.8.zip"),
    prerelease("beta-quansheng-uvk5-1.0.1-beta.0", "radio-module-quansheng-uvk5-1.0.1-beta.0.zip"),
    prerelease("beta-quansheng-uvk5-1.0.0-beta.3", "radio-module-quansheng-uvk5-1.0.0-beta.3.zip"),
  ];

  assert.equal(selectHighestBetaAsset(releases, "quansheng-uvk5").version, "1.0.0-beta.3");
  assert.equal(selectHighestBetaAsset(releases.slice(0, 3), "quansheng-uvk5"), undefined);
});

test("selectHighestBetaAsset accepts the same beta asset on two prereleases", () => {
  const assetName = "radio-module-quansheng-uvk5-1.0.0-beta.1.zip";
  const releases = ["beta-quansheng-uvk5-1.0.0-beta.1-respin", "beta-quansheng-uvk5-1.0.0-beta.1"].map(
    (tagName) => ({
      tag_name: tagName,
      draft: false,
      prerelease: true,
      assets: [{ name: assetName, browser_download_url: `https://example.com/${tagName}/${assetName}` }],
    }),
  );

  assert.equal(selectHighestBetaAsset(releases, "quansheng-uvk5").version, "1.0.0-beta.1");
});

test("selectHighestBetaAsset picks the highest beta on prereleases only", () => {
  const releases = [
    {
      tag_name: "beta-quansheng-uvk5-1.0.0-beta.10",
      draft: false,
      prerelease: true,
      assets: [
        {
          name: "radio-module-quansheng-uvk5-1.0.0-beta.10.zip",
          browser_download_url: "https://example.com/b10.zip",
        },
      ],
    },
    {
      tag_name: "beta-quansheng-uvk5-1.0.0-beta.2",
      draft: false,
      prerelease: true,
      assets: [
        {
          name: "radio-module-quansheng-uvk5-1.0.0-beta.2.zip",
          browser_download_url: "https://example.com/b2.zip",
        },
      ],
    },
    {
      tag_name: "v1.0.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-quansheng-uvk5-1.0.0-beta.99.zip",
          browser_download_url: "https://example.com/wrong-channel.zip",
        },
      ],
    },
    {
      tag_name: "beta-quansheng-uvk5-1.0.0",
      draft: false,
      prerelease: true,
      assets: [
        {
          name: "radio-module-quansheng-uvk5-1.0.0.zip",
          browser_download_url: "https://example.com/stable-name.zip",
        },
      ],
    },
  ];

  const selection = selectHighestBetaAsset(releases, "quansheng-uvk5");
  assert.equal(selection.version, "1.0.0-beta.10");
});

test("pruneGraduatedBetaEntries removes betas below a newer stable", () => {
  const betaCatalog = {
    schemaVersion: 3,
    modules: [
      quanshengBetaSeed("1.0.0-beta.2"),
      quanshengBetaSeed("1.0.1-beta.1"),
    ],
  };
  const stableCatalog = {
    schemaVersion: 3,
    modules: [quanshengStableSeed("1.0.0")],
  };

  const result = pruneGraduatedBetaEntries(betaCatalog, stableCatalog);
  assert.equal(result.catalog.modules.length, 1);
  assert.equal(result.catalog.modules[0].version, "1.0.1-beta.1");
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].action, "graduated");
  assert.equal(result.changes[0].from, "1.0.0-beta.2");
});

test("pruneGraduatedBetaEntries keeps a beta with no stable entry", () => {
  const betaCatalog = { schemaVersion: 3, modules: [quanshengBetaSeed("1.0.0-beta.2")] };
  const stableCatalog = { schemaVersion: 3, modules: [kenwoodCatalogSeed("kenwood-th-f6", "1.11.0")] };

  const result = pruneGraduatedBetaEntries(betaCatalog, stableCatalog);
  assert.deepEqual(result.catalog.modules, betaCatalog.modules);
  assert.deepEqual(result.changes, []);
});

test("syncCatalog beta moves a listed entry to the newest prerelease asset", async () => {
  const base = "https://github.com/springfield-ham-radio/radio-module-quansheng/releases/download";
  const beta2Zip = betaZip("quansheng-uvk5", "1.0.0-beta.2", "Quansheng UV-K5");
  const stableZip = betaZip("quansheng-uvk5", "1.0.1", "Quansheng UV-K5");
  const beta2Url = `${base}/beta-quansheng-uvk5-1.0.0-beta.2/radio-module-quansheng-uvk5-1.0.0-beta.2.zip`;
  const stableUrl = `${base}/v1.0.1/radio-module-quansheng-uvk5-1.0.1.zip`;
  const releases = [
    {
      tag_name: "v1.0.1",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-quansheng-uvk5-1.0.1.zip",
          browser_download_url: stableUrl,
          digest: sha256Integrity(stableZip),
        },
      ],
    },
    {
      tag_name: "beta-quansheng-uvk5-1.0.0-beta.2",
      draft: false,
      prerelease: true,
      assets: [
        {
          name: "radio-module-quansheng-uvk5-1.0.0-beta.2.zip",
          browser_download_url: beta2Url,
          digest: sha256Integrity(beta2Zip),
        },
      ],
    },
  ];
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes("/releases?")) {
      return { ok: true, json: async () => releases };
    }
    if (href === beta2Url) {
      return { ok: true, arrayBuffer: async () => bufferSlice(beta2Zip) };
    }
    if (href === stableUrl) {
      return { ok: true, arrayBuffer: async () => bufferSlice(stableZip) };
    }
    throw new Error(`unexpected URL ${href}`);
  };

  const result = await syncCatalog(
    { schemaVersion: 3, modules: [quanshengBetaSeed("1.0.0-beta.1")] },
    { channel: "beta", fetchImpl },
  );
  assert.equal(result.catalog.modules[0].version, "1.0.0-beta.2");
  assert.equal(result.catalog.modules[0].downloadUrl, beta2Url);
  assert.equal(result.catalog.modules[0].integrity, sha256Integrity(beta2Zip));
  assert.equal(result.changes[0].action, "updated");
  validateCatalog(result.catalog, schema, { channel: "beta" });
});

test("syncCatalog beta keeps a verified entry and rejects a placeholder when no prerelease asset exists", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("/releases?")) {
      return { ok: true, json: async () => [] };
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const kept = await syncCatalog(
    { schemaVersion: 3, modules: [quanshengBetaSeed("1.0.0-beta.1")] },
    { channel: "beta", fetchImpl },
  );
  assert.equal(kept.changes[0].action, "unchanged");
  assert.deepEqual(kept.catalog.modules, [quanshengBetaSeed("1.0.0-beta.1")]);

  await assert.rejects(
    syncCatalog(
      {
        schemaVersion: 3,
        modules: [{ ...quanshengBetaSeed("1.0.0-beta.1"), integrity: `sha256:${"0".repeat(64)}` }],
      },
      { channel: "beta", fetchImpl },
    ),
    /<beta-version>\.zip and its integrity is a placeholder/,
  );
});

test("syncCatalogChannel beta prunes graduated entries against the stable catalog", async () => {
  const directory = mkdtempSync(join(tmpdir(), "catalog-beta-"));
  const betaPath = join(directory, "catalog-beta.json");
  writeFileSync(betaPath, formatCatalog({ schemaVersion: 3, modules: [quanshengBetaSeed("1.0.0-beta.2")] }));
  const fetchImpl = async (url) => {
    if (String(url).includes("/releases?")) {
      return { ok: true, json: async () => [] };
    }
    throw new Error(`unexpected URL ${url}`);
  };

  try {
    const result = await syncCatalogChannel(betaPath, "beta", {
      schema,
      stableCatalogForPrune: { schemaVersion: 3, modules: [quanshengStableSeed("1.0.0")] },
      fetchImpl,
    });
    assert.equal(result.wrote, true);
    assert.deepEqual(
      result.changes.map((change) => change.action),
      ["unchanged", "graduated"],
    );
    assert.equal(readFileSync(betaPath, "utf8"), formatCatalog({ schemaVersion: 3, modules: [] }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("main without --channel runs the stable pass then the beta pass", async () => {
  const directory = mkdtempSync(join(tmpdir(), "catalog-both-"));
  const catalogPath = join(directory, "catalog.json");
  writeFileSync(catalogPath, formatCatalog({ schemaVersion: 3, modules: [communityCatalogSeed()] }));
  const originalLog = console.log;
  console.log = () => {};

  try {
    const report = await main(["--dry-run", "--catalog", catalogPath], {}, async (url) => {
      const href = String(url);
      if (href.includes("radio-module-quansheng/releases?")) {
        return { ok: true, json: async () => [] };
      }
      throw new Error(`unexpected URL ${href}`);
    });
    assert.deepEqual(
      report.channels.map((entry) => entry.channel),
      ["stable", "beta"],
    );
    assert.equal(report.channels[0].catalogPath, catalogPath);
  } finally {
    console.log = originalLog;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("parseArgs accepts only the stable and beta channels", () => {
  assert.equal(parseArgs(["--channel", "beta"]).channel, "beta");
  assert.throws(() => parseArgs(["--channel", "alpha"]), /--channel must be stable or beta/);
});

test("validateCatalog enforces channel-specific versions", () => {
  const betaInStable = {
    schemaVersion: 3,
    modules: [{ ...quanshengBetaSeed("1.0.0-beta.1") }],
  };
  assert.throws(() => validateCatalog(betaInStable, schema, { channel: "stable" }), /major\.minor\.patch/);

  const stableInBeta = {
    schemaVersion: 3,
    modules: [{ ...quanshengStableSeed("1.0.0") }],
  };
  assert.throws(() => validateCatalog(stableInBeta, schema, { channel: "beta" }), /beta\.n/);

  validateCatalog({ schemaVersion: 3, modules: [quanshengBetaSeed("1.0.0-beta.1")] }, schema, {
    channel: "beta",
  });
});

test("catalog-beta.json lists quansheng-uvk5 and validates", () => {
  const text = readFileSync(new URL("../catalog-beta.json", import.meta.url), "utf8");
  const beta = JSON.parse(text);
  assert.equal(beta.schemaVersion, 3);
  assert.equal(beta.modules.length, 1);
  assert.equal(beta.modules[0].id, "quansheng-uvk5");
  validateCatalog(beta, schema, { channel: "beta" });
  // A sync with nothing to change must leave the file byte-identical, or it opens a sync PR.
  assert.equal(formatCatalog(beta), text);
});

test("applyVerifiedAsset beta requires a prerelease and matching beta config", () => {
  const zip = betaZip("quansheng-uvk5", "1.0.0-beta.1", "Quansheng UV-K5");
  const integrity = sha256Integrity(zip);
  const current = quanshengBetaSeed("1.0.0-beta.1");
  const asset = {
    name: "radio-module-quansheng-uvk5-1.0.0-beta.1.zip",
    browser_download_url:
      "https://github.com/springfield-ham-radio/radio-module-quansheng/releases/download/beta-quansheng-uvk5-1.0.0-beta.1/radio-module-quansheng-uvk5-1.0.0-beta.1.zip",
    digest: integrity,
  };
  const release = { tag_name: "beta-quansheng-uvk5-1.0.0-beta.1", draft: false, prerelease: true };

  const result = applyVerifiedAsset(
    current,
    { asset, release, version: "1.0.0-beta.1" },
    zip,
    "beta",
  );
  assert.equal(result.module.version, "1.0.0-beta.1");
  validateCatalog({ schemaVersion: 3, modules: [result.module] }, schema, { channel: "beta" });

  assert.throws(
    () =>
      applyVerifiedAsset(
        current,
        {
          asset,
          release: { ...release, prerelease: false },
          version: "1.0.0-beta.1",
        },
        zip,
        "beta",
      ),
    /not a prerelease/,
  );
  assert.throws(
    () =>
      applyVerifiedAsset(
        current,
        { asset: { ...asset, digest: `sha256:${"ab".repeat(32)}` }, release, version: "1.0.0-beta.1" },
        zip,
        "beta",
      ),
    /does not match release asset digest/,
  );

  const badConfigZip = betaZip("quansheng-uvk5", "1.0.0-beta.2", "Quansheng UV-K5");
  const badDigest = sha256Integrity(badConfigZip);
  assert.throws(
    () =>
      applyVerifiedAsset(
        current,
        {
          asset: { ...asset, digest: badDigest },
          release,
          version: "1.0.0-beta.1",
        },
        badConfigZip,
        "beta",
      ),
    /does not match asset version/,
  );
});

test("parsePerRadioAssetName accepts per-radio assets and rejects manufacturer zips", () => {
  assert.equal(parsePerRadioAssetName("radio-module-kenwood-th-f6-1.11.0.zip", "kenwood-th-f6"), "1.11.0");
  assert.equal(parsePerRadioAssetName("radio-module-kenwood-1.11.6.zip", "kenwood-th-f6"), undefined);
  assert.equal(parsePerRadioAssetName("radio-module-kenwood-th-d74-1.11.1.zip", "kenwood-th-f6"), undefined);
});

test("compareSemver orders catalog versions", () => {
  assert.equal(compareSemver("1.11.2", "1.9.2"), 1);
  assert.equal(compareSemver("3.6.1", "3.7.1"), -1);
  assert.equal(compareSemver("3.7.1", "3.7.1"), 0);
});

test("selectHighestPerRadioAsset picks the highest semver across releases", () => {
  const releases = [
    {
      tag_name: "v1.12.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-kenwood-th-d74-1.11.2.zip",
          browser_download_url: "https://example.com/th-d74-1.11.2.zip",
        },
      ],
    },
    {
      tag_name: "v1.11.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-kenwood-th-d74-1.11.1.zip",
          browser_download_url: "https://example.com/th-d74-1.11.1.zip",
        },
        {
          name: "radio-module-kenwood-th-f6-1.11.0.zip",
          browser_download_url: "https://example.com/th-f6.zip",
        },
      ],
    },
  ];

  const thD74 = selectHighestPerRadioAsset(releases, "kenwood-th-d74");
  assert.equal(thD74.version, "1.11.2");
  assert.equal(thD74.asset.name, "radio-module-kenwood-th-d74-1.11.2.zip");

  const thF6 = selectHighestPerRadioAsset(releases, "kenwood-th-f6");
  assert.equal(thF6.version, "1.11.0");
});

test("selectHighestPerRadioAsset skips drafts and prereleases", () => {
  const releases = [
    {
      tag_name: "v9.0.0",
      draft: true,
      prerelease: false,
      assets: [{ name: "radio-module-baofeng-uv5r-9.0.0.zip", browser_download_url: "https://example.com" }],
    },
    {
      tag_name: "v3.8.0-beta.1",
      draft: false,
      prerelease: true,
      assets: [{ name: "radio-module-baofeng-uv5r-3.8.0.zip", browser_download_url: "https://example.com" }],
    },
    {
      tag_name: "v3.7.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-baofeng-uv5r-3.7.0.zip",
          browser_download_url: "https://example.com/stable.zip",
        },
      ],
    },
  ];

  const selection = selectHighestPerRadioAsset(releases, "baofeng-uv5r");
  assert.equal(selection.version, "3.7.0");
});

test("configFromZip reads a single config and rejects multiple configs", () => {
  const zip = storedZip([
    {
      name: "configs/baofeng-uv5r.json",
      content: Buffer.from(
        JSON.stringify({
          id: { model: "baofeng-uv5r", name: "Baofeng UV-5R" },
          version: "3.7.0",
          minApiVersion: "18.0.1",
        }),
      ),
    },
  ]);

  assert.deepEqual(configFromZip(zip, "baofeng-uv5r"), {
    modelId: "baofeng-uv5r",
    name: "Baofeng UV-5R",
    version: "3.7.0",
    minApiVersion: "18.0.1",
    config: "configs/baofeng-uv5r.json",
  });

  const multi = storedZip([
    {
      name: "configs/kenwood-th-f6.json",
      content: Buffer.from(
        JSON.stringify({
          id: { model: "kenwood-th-f6", name: "Kenwood TH-F6" },
          version: "1.11.0",
          minApiVersion: "18.0.1",
        }),
      ),
    },
    {
      name: "configs/kenwood-th-d74.json",
      content: Buffer.from(
        JSON.stringify({
          id: { model: "kenwood-th-d74", name: "Kenwood TH-D74" },
          version: "1.11.1",
          minApiVersion: "18.0.1",
        }),
      ),
    },
  ]);
  assert.throws(() => configFromZip(multi, "kenwood-th-f6"), /exactly one configs/);
});

test("configFromZip reads configs from a deflated module zip", () => {
  const directory = mkdtempSync(join(tmpdir(), "catalog-zip-"));
  try {
    mkdirSync(join(directory, "configs"));
    writeFileSync(
      join(directory, "configs", "kenwood-th-f6.json"),
      JSON.stringify({
        id: { model: "kenwood-th-f6", name: "Kenwood TH-F6" },
        version: "1.11.0",
        minApiVersion: "18.0.1",
      }),
    );
    const zipPath = join(directory, "module.zip");
    const zipResult = spawnSync("zip", ["-r", zipPath, "configs"], { cwd: directory, encoding: "utf8" });
    assert.equal(zipResult.status, 0, zipResult.stderr);

    const config = configFromZip(readFileSync(zipPath), "kenwood-th-f6");
    assert.equal(config.modelId, "kenwood-th-f6");
    assert.equal(config.version, "1.11.0");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("applyVerifiedAsset refreshes release fields and keeps manufacturer metadata", () => {
  const zip = storedZip([
    {
      name: "configs/baofeng-uv5r.json",
      content: Buffer.from(
        JSON.stringify({
          id: { model: "baofeng-uv5r", name: "Baofeng UV-5R" },
          version: "3.7.1",
          minApiVersion: "18.0.1",
        }),
      ),
    },
  ]);
  const integrity = sha256Integrity(zip);
  const current = {
    id: "baofeng-uv5r",
    package: "@springfield/radio-module-baofeng-uv5r",
    manufacturer: "Baofeng",
    description: "Baofeng UV-5R series (UV-5R and UV-5RE Plus share one config)",
    name: "Baofeng UV-5R",
    version: "3.6.1",
    config: "configs/baofeng-uv5r.json",
    minApiVersion: "17.3.0",
    downloadUrl:
      "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.6.1/radio-module-baofeng-uv5r-3.6.1.zip",
    integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
  };
  const release = {
    tag_name: "v3.7.1",
    draft: false,
    prerelease: false,
  };
  const asset = {
    name: "radio-module-baofeng-uv5r-3.7.1.zip",
    browser_download_url:
      "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.7.1/radio-module-baofeng-uv5r-3.7.1.zip",
    digest: integrity,
  };

  const result = applyVerifiedAsset(current, { asset, release, version: "3.7.1" }, zip);
  assert.equal(result.change.action, "updated");
  assert.equal(result.module.version, "3.7.1");
  assert.equal(result.module.integrity, integrity);
  assert.equal(result.module.manufacturer, "Baofeng");
  assert.equal(result.module.description, current.description);
  assert.equal(result.module.minApiVersion, "18.0.1");
  validateCatalog({ schemaVersion: 3, modules: [result.module] }, schema);
});

test("applyVerifiedAsset rejects a draft and a checksum that does not match the zip", () => {
  const zip = storedZip([
    {
      name: "configs/baofeng-uv5r.json",
      content: Buffer.from(
        JSON.stringify({
          id: { model: "baofeng-uv5r", name: "Baofeng UV-5R" },
          version: "3.7.1",
          minApiVersion: "18.0.1",
        }),
      ),
    },
  ]);
  const current = {
    id: "baofeng-uv5r",
    version: "3.6.1",
    downloadUrl:
      "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.6.1/radio-module-baofeng-uv5r-3.6.1.zip",
  };
  const asset = {
    name: "radio-module-baofeng-uv5r-3.7.1.zip",
    browser_download_url:
      "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.7.1/radio-module-baofeng-uv5r-3.7.1.zip",
    digest: sha256Integrity(zip),
  };

  assert.throws(
    () =>
      applyVerifiedAsset(
        current,
        { asset, release: { tag_name: "v3.7.1", draft: true, prerelease: false }, version: "3.7.1" },
        zip,
      ),
    /not a published release/,
  );
  assert.throws(
    () =>
      applyVerifiedAsset(
        current,
        { asset, release: { tag_name: "v3.7.1", draft: false, prerelease: true }, version: "3.7.1" },
        zip,
      ),
    /not a published release/,
  );
  assert.throws(
    () =>
      applyVerifiedAsset(
        current,
        {
          asset: { ...asset, digest: `sha256:${"ab".repeat(32)}` },
          release: { tag_name: "v3.7.1", draft: false, prerelease: false },
          version: "3.7.1",
        },
        zip,
      ),
    /does not match release asset digest/,
  );
});

test("syncCatalog resolves Kenwood radios when the latest release only ships one zip", async () => {
  const thF6Zip = kenwoodZip("kenwood-th-f6", "1.11.0", "Kenwood TH-F6");
  const thD74OldZip = kenwoodZip("kenwood-th-d74", "1.11.1", "Kenwood TH-D74");
  const thD74NewZip = kenwoodZip("kenwood-th-d74", "1.11.2", "Kenwood TH-D74");
  const thF6Integrity = sha256Integrity(thF6Zip);
  const thD74OldIntegrity = sha256Integrity(thD74OldZip);
  const thD74NewIntegrity = sha256Integrity(thD74NewZip);

  const releases = [
    {
      tag_name: "v1.12.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-kenwood-th-d74-1.11.2.zip",
          browser_download_url:
            "https://github.com/springfield-ham-radio/radio-module-kenwood/releases/download/v1.12.0/radio-module-kenwood-th-d74-1.11.2.zip",
          digest: thD74NewIntegrity,
        },
      ],
    },
    {
      tag_name: "v1.11.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-kenwood-th-f6-1.11.0.zip",
          browser_download_url:
            "https://github.com/springfield-ham-radio/radio-module-kenwood/releases/download/v1.11.0/radio-module-kenwood-th-f6-1.11.0.zip",
          digest: thF6Integrity,
        },
        {
          name: "radio-module-kenwood-th-d74-1.11.1.zip",
          browser_download_url:
            "https://github.com/springfield-ham-radio/radio-module-kenwood/releases/download/v1.11.0/radio-module-kenwood-th-d74-1.11.1.zip",
          digest: thD74OldIntegrity,
        },
      ],
    },
  ];

  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes("/releases?")) {
      return { ok: true, json: async () => releases };
    }
    if (href.endsWith("radio-module-kenwood-th-f6-1.11.0.zip")) {
      return { ok: true, arrayBuffer: async () => bufferSlice(thF6Zip) };
    }
    if (href.endsWith("radio-module-kenwood-th-d74-1.11.2.zip")) {
      return { ok: true, arrayBuffer: async () => bufferSlice(thD74NewZip) };
    }
    throw new Error(`unexpected URL ${href}`);
  };

  const catalog = {
    schemaVersion: 3,
    modules: [
      kenwoodCatalogSeed("kenwood-th-f6", "1.10.0"),
      kenwoodCatalogSeed("kenwood-th-d74", "1.10.0"),
    ],
  };

  const result = await syncCatalog(catalog, { fetchImpl });
  assert.equal(result.catalog.modules[0].version, "1.11.0");
  assert.equal(result.catalog.modules[0].integrity, thF6Integrity);
  assert.equal(result.catalog.modules[1].version, "1.11.2");
  assert.equal(result.catalog.modules[1].integrity, thD74NewIntegrity);
  validateCatalog(result.catalog, schema);
});

test("validateCatalog rejects placeholder integrity", () => {
  const catalog = {
    schemaVersion: 3,
    modules: [
      {
        ...kenwoodCatalogSeed("kenwood-th-f6", "1.11.0"),
        integrity: `sha256:${"0".repeat(64)}`,
      },
    ],
  };

  assert.equal(isPlaceholderIntegrity(catalog.modules[0].integrity), true);
  assert.throws(() => validateCatalog(catalog, schema), /placeholder/);
});

test("syncCatalog leaves a verified entry unchanged when no per-radio asset exists yet", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => [
      {
        tag_name: "v1.11.6",
        draft: false,
        prerelease: false,
        assets: [{ name: "radio-module-kenwood-1.11.6.zip", browser_download_url: "https://example.com" }],
      },
    ],
  });

  const catalog = {
    schemaVersion: 3,
    modules: [kenwoodCatalogSeed("kenwood-th-f6", "1.11.0")],
  };

  const result = await syncCatalog(catalog, { fetchImpl });
  assert.equal(result.changes[0].action, "unchanged");
  assert.equal(result.changes[0].reason, "no published per-radio asset");
  assert.deepEqual(result.catalog.modules[0], catalog.modules[0]);
  validateCatalog(result.catalog, schema);
});

test("syncCatalog fails when a model has no per-radio asset and a placeholder integrity", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => [
      {
        tag_name: "v3.7.2",
        draft: false,
        prerelease: false,
        assets: [{ name: "radio-module-baofeng-3.7.2.zip", browser_download_url: "https://example.com/old.zip" }],
      },
    ],
  });
  const catalog = {
    schemaVersion: 3,
    modules: [
      {
        ...kenwoodCatalogSeed("baofeng-uv5r", "3.7.0"),
        package: "@springfield/radio-module-baofeng-uv5r",
        manufacturer: "Baofeng",
        name: "Baofeng UV-5R",
        config: "configs/baofeng-uv5r.json",
        downloadUrl:
          "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.7.0/radio-module-baofeng-uv5r-3.7.0.zip",
        integrity: `sha256:${"0".repeat(64)}`,
      },
    ],
  };

  await assert.rejects(() => syncCatalog(catalog, { fetchImpl }), /placeholder/);
});

test("formatCatalog round-trips catalog.json", () => {
  const catalog = JSON.parse(readFileSync(new URL("../catalog.json", import.meta.url), "utf8"));
  const formatted = formatCatalog(catalog);
  const parsed = JSON.parse(formatted);
  assert.equal(formatted, formatCatalog(parsed));
  assert.equal(parsed.schemaVersion, 3);
});

test("catalog.json must not ship placeholder integrity", () => {
  const catalog = JSON.parse(readFileSync(new URL("../catalog.json", import.meta.url), "utf8"));
  for (const moduleEntry of catalog.modules) {
    assert.equal(
      isPlaceholderIntegrity(moduleEntry.integrity),
      false,
      `${moduleEntry.id} integrity is a placeholder and must not be merged or served`,
    );
    assert.equal(moduleEntry.tier, "official", `${moduleEntry.id} must be marked official`);
    assert.equal(moduleEntry.publisher, undefined);
    assert.equal(moduleEntry.deprecated, undefined);
    assert.equal(moduleTier(moduleEntry), "official");
  }
  validateCatalog(catalog, schema);
  parseModuleCatalog(JSON.stringify(catalog));
});

test("validateCatalog defaults a missing tier to official", () => {
  const catalog = {
    schemaVersion: 3,
    modules: [kenwoodCatalogSeed("kenwood-th-f6", "1.11.0")],
  };
  assert.equal(catalog.modules[0].tier, undefined);
  assert.equal(moduleTier(catalog.modules[0]), "official");
  validateCatalog(catalog, schema);
});

test("validateCatalog accepts a community entry and rejects a missing publisher", () => {
  const entry = communityCatalogSeed();
  validateCatalog({ schemaVersion: 3, modules: [entry] }, schema);

  const missingPublisher = { ...entry };
  delete missingPublisher.publisher;
  assert.throws(
    () => validateCatalog({ schemaVersion: 3, modules: [missingPublisher] }, schema),
    /publisher is required/,
  );

  assert.throws(
    () =>
      validateCatalog(
        {
          schemaVersion: 3,
          modules: [{ ...entry, tier: "unverified" }],
        },
        schema,
      ),
    /tier must be one of/,
  );
});

test("validateCatalog requires the GitHub owner to match the tier", () => {
  const communityOnOrg = {
    ...communityCatalogSeed(),
    downloadUrl:
      "https://github.com/springfield-ham-radio/radio-module-example/releases/download/v1.2.3/radio-module-example-ht-1.2.3.zip",
  };
  assert.throws(
    () => validateCatalog({ schemaVersion: 3, modules: [communityOnOrg] }, schema),
    /outside springfield-ham-radio/,
  );

  const officialOutside = {
    ...kenwoodCatalogSeed("kenwood-th-f6", "1.11.0"),
    tier: "official",
    downloadUrl:
      "https://github.com/example-club/radio-module-kenwood/releases/download/v1.11.0/radio-module-kenwood-th-f6-1.11.0.zip",
  };
  assert.throws(
    () => validateCatalog({ schemaVersion: 3, modules: [officialOutside] }, schema),
    /from springfield-ham-radio/,
  );
});

test("validateCatalog checks deprecated reason and date", () => {
  const entry = {
    ...kenwoodCatalogSeed("kenwood-th-f6", "1.11.0"),
    tier: "official",
    deprecated: {
      date: "2026-10-01",
      reason: "Write fails after firmware 1.2",
    },
  };
  validateCatalog({ schemaVersion: 3, modules: [entry] }, schema);

  assert.throws(
    () =>
      validateCatalog(
        {
          schemaVersion: 3,
          modules: [{ ...entry, deprecated: { reason: "Broken write" } }],
        },
        schema,
      ),
    /deprecated\.date is required/,
  );
  assert.throws(
    () =>
      validateCatalog(
        {
          schemaVersion: 3,
          modules: [
            {
              ...entry,
              deprecated: { reason: "Broken write", date: "2026-02-31" },
            },
          ],
        },
        schema,
      ),
    /deprecated\.date must be a YYYY-MM-DD date/,
  );
  assert.throws(
    () =>
      validateCatalog(
        {
          schemaVersion: 3,
          modules: [{ ...entry, deprecated: { reason: "   ", date: "2026-10-01" } }],
        },
        schema,
      ),
    /deprecated\.reason/,
  );
});

test("syncCatalog leaves a community entry pinned and does not contact GitHub", async () => {
  const entry = communityCatalogSeed();
  const fetchImpl = async (url) => {
    throw new Error(`community sync must not fetch ${url}`);
  };
  const result = await syncCatalog({ schemaVersion: 3, modules: [entry] }, { fetchImpl });
  assert.deepEqual(result.catalog.modules[0], entry);
  assert.equal(result.changes[0].action, "unchanged");
  assert.equal(result.changes[0].reason, "community entry is pinned to a reviewed release");
  validateCatalog(result.catalog, schema);
});

test("applyVerifiedAsset keeps tier and deprecated on an official update", () => {
  const zip = storedZip([
    {
      name: "configs/baofeng-uv5r.json",
      content: Buffer.from(
        JSON.stringify({
          id: { model: "baofeng-uv5r", name: "Baofeng UV-5R" },
          version: "3.7.1",
          minApiVersion: "18.0.1",
        }),
      ),
    },
  ]);
  const integrity = sha256Integrity(zip);
  const deprecated = { reason: "Read times out on hardware rev B", date: "2026-09-01" };
  const current = {
    id: "baofeng-uv5r",
    package: "@springfield/radio-module-baofeng-uv5r",
    manufacturer: "Baofeng",
    name: "Baofeng UV-5R",
    tier: "official",
    version: "3.6.1",
    config: "configs/baofeng-uv5r.json",
    minApiVersion: "17.3.0",
    downloadUrl:
      "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.6.1/radio-module-baofeng-uv5r-3.6.1.zip",
    integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
    deprecated,
  };
  const result = applyVerifiedAsset(
    current,
    {
      asset: {
        name: "radio-module-baofeng-uv5r-3.7.1.zip",
        browser_download_url:
          "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.7.1/radio-module-baofeng-uv5r-3.7.1.zip",
        digest: integrity,
      },
      release: { tag_name: "v3.7.1", draft: false, prerelease: false },
      version: "3.7.1",
    },
    zip,
  );
  assert.equal(result.module.tier, "official");
  assert.equal(result.module.publisher, undefined);
  assert.deepEqual(result.module.deprecated, deprecated);
  assert.equal(result.module.version, "3.7.1");
  validateCatalog({ schemaVersion: 3, modules: [result.module] }, schema);
});

test("verifyCommunityPins checks only community zips", async () => {
  const zip = storedZip([
    {
      name: "configs/example-ht.json",
      content: Buffer.from("{}"),
    },
  ]);
  const integrity = sha256Integrity(zip);
  const community = {
    ...communityCatalogSeed(),
    integrity,
  };
  const official = kenwoodCatalogSeed("kenwood-th-f6", "1.11.0");
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url) === community.downloadUrl) {
      return { ok: true, arrayBuffer: async () => bufferSlice(zip) };
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const errors = await verifyCommunityPins(
    { schemaVersion: 3, modules: [official, community] },
    fetchImpl,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(calls, [community.downloadUrl]);

  const mismatch = await verifyCommunityPins(
    {
      schemaVersion: 3,
      modules: [
        {
          ...community,
          integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
        },
      ],
    },
    fetchImpl,
  );
  assert.equal(mismatch.length, 1);
  assert.match(mismatch[0], /does not match downloaded zip/);
});

test("formatCatalog writes deprecated with reason before date", () => {
  const formatted = formatCatalog({
    schemaVersion: 3,
    modules: [
      {
        integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
        deprecated: { date: "2026-10-01", reason: "No maintainer response for 90 days" },
        id: "kenwood-th-f6",
        tier: "official",
      },
    ],
  });
  const parsed = JSON.parse(formatted);
  assert.deepEqual(Object.keys(parsed.modules[0]), ["id", "tier", "integrity", "deprecated"]);
  assert.deepEqual(Object.keys(parsed.modules[0].deprecated), ["reason", "date"]);
});

test("dry-run does not write the catalog", async () => {
  const zip = storedZip([
    {
      name: "configs/baofeng-uv5r.json",
      content: Buffer.from(
        JSON.stringify({
          id: { model: "baofeng-uv5r", name: "Baofeng UV-5R" },
          version: "3.7.0",
          minApiVersion: "18.0.1",
        }),
      ),
    },
  ]);
  const integrity = sha256Integrity(zip);
  const downloadUrl =
    "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v3.7.0/radio-module-baofeng-uv5r-3.7.0.zip";
  const releases = [
    {
      tag_name: "v3.7.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "radio-module-baofeng-uv5r-3.7.0.zip",
          browser_download_url: downloadUrl,
          digest: integrity,
        },
      ],
    },
  ];
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes("/releases?")) {
      return { ok: true, json: async () => releases };
    }
    if (href === downloadUrl) {
      return { ok: true, arrayBuffer: async () => bufferSlice(zip) };
    }
    throw new Error(`unexpected URL ${href}`);
  };

  const directory = mkdtempSync(join(tmpdir(), "catalog-dry-"));
  const catalogPath = join(directory, "catalog.json");
  const original = {
    schemaVersion: 3,
    modules: [
      {
        id: "baofeng-uv5r",
        package: "@springfield/radio-module-baofeng-uv5r",
        manufacturer: "Baofeng",
        description: "Baofeng UV-5R series (UV-5R and UV-5RE Plus share one config)",
        name: "Baofeng UV-5R",
        version: "9.9.9",
        config: "configs/baofeng-uv5r.json",
        minApiVersion: "18.0.1",
        downloadUrl:
          "https://github.com/springfield-ham-radio/radio-module-baofeng/releases/download/v9.9.9/radio-module-baofeng-uv5r-9.9.9.zip",
        integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
      },
    ],
  };
  const originalText = `${JSON.stringify(original, null, 2)}\n`;
  writeFileSync(catalogPath, originalText);

  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => {
    logs.push(args.join(" "));
  };
  try {
    const report = await main(
      [
        "--dry-run",
        "--catalog",
        catalogPath,
        "--schema",
        new URL("../catalog.schema.json", import.meta.url).pathname,
      ],
      {},
      fetchImpl,
    );
    const output = logs.join("\n");
    assert.equal(report.dryRun, true);
    assert.equal(report.wrote, false);
    assert.equal(report.changes[0].action, "updated");
    assert.equal(report.changes[0].to, "3.7.0");
    assert.match(output, /baofeng-uv5r: updated 9\.9\.9 -> 3\.7\.0/);
    assert.match(output, /dry-run/);
    assert.equal(readFileSync(catalogPath, "utf8"), originalText);
  } finally {
    console.log = originalLog;
    rmSync(directory, { recursive: true, force: true });
  }
});

function communityCatalogSeed() {
  return {
    id: "example-ht",
    package: "@springfield/radio-module-example-ht",
    manufacturer: "Example",
    name: "Example HT",
    tier: "community",
    publisher: "Example Amateur Radio",
    version: "1.2.3",
    config: "configs/example-ht.json",
    minApiVersion: "18.0.1",
    downloadUrl:
      "https://github.com/example-club/radio-module-example/releases/download/v1.2.3/radio-module-example-ht-1.2.3.zip",
    integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
  };
}

function quanshengBetaSeed(version) {
  return {
    id: "quansheng-uvk5",
    package: "@springfield/radio-module-quansheng-uvk5",
    manufacturer: "Quansheng",
    name: "Quansheng UV-K5",
    version,
    config: "configs/quansheng-uvk5.json",
    minApiVersion: "18.8.0",
    downloadUrl: `https://github.com/springfield-ham-radio/radio-module-quansheng/releases/download/beta-quansheng-uvk5-${version}/radio-module-quansheng-uvk5-${version}.zip`,
    integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
  };
}

function quanshengStableSeed(version) {
  return {
    id: "quansheng-uvk5",
    package: "@springfield/radio-module-quansheng-uvk5",
    manufacturer: "Quansheng",
    name: "Quansheng UV-K5",
    version,
    config: "configs/quansheng-uvk5.json",
    minApiVersion: "18.8.0",
    downloadUrl: `https://github.com/springfield-ham-radio/radio-module-quansheng/releases/download/v${version}/radio-module-quansheng-uvk5-${version}.zip`,
    integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
  };
}

function betaZip(modelId, version, name) {
  return storedZip([
    {
      name: `configs/${modelId}.json`,
      content: Buffer.from(
        JSON.stringify({
          id: { model: modelId, name },
          version,
          minApiVersion: "18.8.0",
        }),
      ),
    },
  ]);
}

function kenwoodCatalogSeed(modelId, version) {
  return {
    id: modelId,
    package: `@springfield/radio-module-${modelId}`,
    manufacturer: "Kenwood",
    name: `Kenwood ${modelId}`,
    version,
    config: `configs/${modelId}.json`,
    minApiVersion: "18.0.1",
    downloadUrl: `https://github.com/springfield-ham-radio/radio-module-kenwood/releases/download/v0.0.0/radio-module-${modelId}-${version}.zip`,
    integrity: "sha256:2020c229dc81230f8305464e2eb327e508e21b41ea4651f1a60b9f18672da9ce",
  };
}

function kenwoodZip(modelId, version, name) {
  return storedZip([
    {
      name: `configs/${modelId}.json`,
      content: Buffer.from(
        JSON.stringify({
          id: { model: modelId, name },
          version,
          minApiVersion: "18.0.1",
        }),
      ),
    },
  ]);
}

function bufferSlice(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function storedZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const file of files) {
    const name = Buffer.from(file.name);
    const content = file.content;
    const crc = crc32(content);
    const local = Buffer.alloc(30 + name.length + content.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    content.copy(local, 30 + name.length);
    locals.push(local);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(content.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length;
  }

  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  deflateRawSync(Buffer.from("catalog"));
  return Buffer.concat([...locals, centralDirectory, end]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
