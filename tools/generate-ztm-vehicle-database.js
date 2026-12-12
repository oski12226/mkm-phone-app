"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SOURCE_URL = "https://files.cloudgdansk.pl/d/otwarte-dane/ztm/baza-pojazdow.json?v=2";
const SOURCE_PAGE_URL = "https://ztm.gda.pl/ztm/baza-pojazdow";
const RECORD_FIELDS = [
  "vehicleCode",
  "carrirer",
  "transportationType",
  "brand",
  "model",
  "productionYear",
  "length",
  "driveType",
  "url"
];
const REQUIRED_FIELDS = [
  "vehicleCode",
  "carrirer",
  "transportationType",
  "brand",
  "model",
  "productionYear"
];

function normalizeText(value) {
  return String(value ?? "").normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
}

function normalizeVehicleCode(value) {
  const code = normalizeText(value).replace(/\s+/g, "").toUpperCase();
  const numericCode = code.match(/^(\d+)(?:\.0+)?$/);
  return numericCode ? numericCode[1].replace(/^0+(?=\d)/, "") : code;
}

function getRecords(payload) {
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.vehicles)) return payload.vehicles;
  if (Array.isArray(payload?.records)) return payload.records;
  if (Array.isArray(payload)) return payload;
  throw new Error("Official ZTM JSON has no supported vehicle record array");
}

function cleanValue(value) {
  if (typeof value === "string") {
    const text = normalizeText(value);
    return text || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function createDatabase(payload, generatedAtDate) {
  const sourceRecords = getRecords(payload);
  const records = [];
  const missingFieldCounts = Object.fromEntries(REQUIRED_FIELDS.map(field => [field, 0]));
  const codeOccurrences = new Map();
  let normalizedCodeRepairs = 0;

  for (const sourceRecord of sourceRecords) {
    if (!sourceRecord || typeof sourceRecord !== "object" || Array.isArray(sourceRecord)) continue;
    const record = {};
    for (const field of RECORD_FIELDS) {
      const value = cleanValue(sourceRecord[field]);
      if (value !== null) record[field] = value;
      if (REQUIRED_FIELDS.includes(field) && value === null) missingFieldCounts[field]++;
    }

    if (!record.vehicleCode) continue;
    const normalizedCode = normalizeVehicleCode(record.vehicleCode);
    if (!normalizedCode) continue;
    if (normalizedCode !== normalizeText(record.vehicleCode).replace(/\s+/g, "").toUpperCase()) {
      normalizedCodeRepairs++;
    }
    codeOccurrences.set(normalizedCode, (codeOccurrences.get(normalizedCode) || 0) + 1);
    records.push(record);
  }

  records.sort((left, right) => {
    const leftCode = normalizeVehicleCode(left.vehicleCode);
    const rightCode = normalizeVehicleCode(right.vehicleCode);
    if (leftCode !== rightCode) return leftCode < rightCode ? -1 : 1;
    return left.vehicleCode < right.vehicleCode ? -1 : left.vehicleCode > right.vehicleCode ? 1 : 0;
  });

  const sourceMetadata = payload?.metadata || {};
  const sourceDate = sourceMetadata.sourceDate || null;
  const sourceGenerationDate = sourceMetadata.generationDate || null;
  const sourceDateVersion = sourceDate ? normalizeText(sourceDate).slice(0, 10) : "undated";
  const duplicateCodes = [...codeOccurrences.entries()]
    .filter(([, count]) => count > 1)
    .map(([vehicleCode, count]) => ({vehicleCode, count}));

  return {
    database: {
      metadata: {
        schemaVersion: 1,
        databaseVersion: `1-${sourceDateVersion}`,
        sourceUrl: SOURCE_URL,
        sourcePageUrl: SOURCE_PAGE_URL,
        sourceDate,
        sourceGenerationDate,
        generatedAtDate,
        recordCount: records.length,
        normalizedCodeCount: codeOccurrences.size,
        duplicateNormalizedCodes: duplicateCodes,
        normalizedCodeRepairs,
        missingFieldCounts
      },
      records
    },
    report: {
      sourceRecordCount: sourceRecords.length,
      outputRecordCount: records.length,
      normalizedCodeCount: codeOccurrences.size,
      duplicateNormalizedCodes: duplicateCodes,
      normalizedCodeRepairs,
      missingFieldCounts
    }
  };
}

function main() {
  const [sourcePath, outputPath, generatedAtDate = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
  if (!sourcePath || !outputPath) {
    throw new Error("Usage: node tools/generate-ztm-vehicle-database.js <source.json> <output.json> [YYYY-MM-DD]");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(generatedAtDate)) {
    throw new Error("generatedAtDate must use YYYY-MM-DD");
  }

  const payload = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  const {database, report} = createDatabase(payload, generatedAtDate);
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), {recursive: true});
  fs.writeFileSync(outputPath, `${JSON.stringify(database)}\n`, "utf8");
  console.log(JSON.stringify({
    databaseVersion: database.metadata.databaseVersion,
    generatedAtDate,
    ...report
  }, null, 2));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  createDatabase,
  normalizeVehicleCode
};
