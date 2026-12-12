"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const API_URL = "https://gdansk-transport-api.oskarflis106.workers.dev/";
const LOCAL_DATABASE_URL = "data/ztm-vehicle-database.json";
const NETWORK_DATABASE_URL = "https://files.cloudgdansk.pl/d/otwarte-dane/ztm/baza-pojazdow.json?v=2";
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const database = JSON.parse(fs.readFileSync(
  path.join(__dirname, "..", "data", "ztm-vehicle-database.json"),
  "utf8"
));
const helperStart = html.indexOf("function normalizeVehicleCode(value) {");
const helperEnd = html.indexOf("\nfunction getDelay(v)", helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, "Could not locate vehicle database helpers in index.html");
const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
  .filter(([, attributes, body]) => !/\bsrc\s*=/i.test(attributes) && body.trim());
assert.ok(inlineScripts.length, "Could not locate inline application JavaScript");
inlineScripts.forEach(([, , body], index) => {
  new vm.Script(body, {filename: `index.html inline script ${index + 1}`});
});

function createContext(fetchImpl = async () => { throw new Error("offline"); }) {
  const calls = {stats: 0, lists: 0, maps: 0, status: 0, selections: 0};
  const context = vm.createContext({
    VEHICLE_DATABASE_LOCAL_URL: LOCAL_DATABASE_URL,
    VEHICLE_DATABASE_URL: NETWORK_DATABASE_URL,
    vehicleDatabase: new Map(),
    vehicleDatabaseAmbiguousCodes: new Set(),
    vehicleDatabaseRecordCount: 0,
    vehicleDatabaseRevision: 0,
    vehicleDatabaseLoaded: false,
    vehicleDatabaseUpdated: null,
    vehicleDatabaseGeneratedAt: null,
    vehicleDatabaseVersion: null,
    vehicleDatabaseSource: "",
    vehicleDatabaseLoadError: null,
    vehicleDatabaseLoadPromise: null,
    vehicleDatabaseStatusMessage: "",
    vehicleDatabaseStatusClass: "",
    liveApiStatusMessage: "",
    liveApiStatusClass: "",
    renderedListKeys: new Map([["vehicles", "stale"]]),
    selectedVehicle: null,
    fetch: fetchImpl,
    console: {warn() {}, error() {}},
    renderSourceStatus() { calls.status++; },
    updateStats() { calls.stats++; },
    renderVehicles() { calls.lists++; },
    updateMap() { calls.maps++; },
    selectVehicle() { calls.selections++; }
  });
  vm.runInContext(html.slice(helperStart, helperEnd), context, {filename: "index.html vehicle database helpers"});
  return {context, calls};
}

function response(data, status = 200) {
  return {ok: status >= 200 && status < 300, status, json: async () => data};
}

function fieldSources(context, record, vehicle) {
  const config = {
    operator: ["operator", context.getVehicleOperator(vehicle, record)],
    brand: ["brand", context.getVehicleBrand(record, vehicle)],
    model: ["model", context.getVehicleModel(record, vehicle)],
    productionYear: ["productionYear", context.getVehicleProductionYear(record, vehicle)]
  };
  const fields = {};
  for (const [field, value] of Object.values(config)) {
    const official = context.getVehicleDataText(field, record, null);
    const liveApi = context.getVehicleDataText(field, null, vehicle);
    fields[field] = {
      value: value || "Nie podano",
      source: official ? "ztm" : liveApi ? "liveApi" : "missing"
    };
  }
  return fields;
}

async function verifyOfflineLoading() {
  const offline = createContext(async url => {
    if (url === LOCAL_DATABASE_URL) return response(database);
    throw new Error("offline");
  });
  offline.context.selectedVehicle = "test-vehicle";
  await offline.context.loadVehicleDatabase();
  await new Promise(setImmediate);
  assert.equal(offline.context.vehicleDatabaseLoaded, true, "Bundled database must load without network");
  assert.equal(offline.context.vehicleDatabaseSource, "local");
  assert.equal(offline.context.vehicleDatabase.size, database.metadata.recordCount);
  assert.match(offline.context.vehicleDatabaseStatusMessage, /lokalna/);
  assert.match(offline.context.vehicleDatabaseStatusMessage, /aktualizacja online nieudana/);
  assert.ok(offline.context.vehicleDatabaseRevision > 0, "Database load must invalidate rendered state");
  assert.ok(offline.calls.selections > 0, "Database load must rebuild an already selected vehicle");
  assert.equal(offline.context.renderedListKeys.size, 0, "Database load must clear rendered-list caches");

  const networkFallback = createContext(async url => {
    if (url === LOCAL_DATABASE_URL) return response({}, 404);
    if (url === NETWORK_DATABASE_URL) return response({
      metadata: database.metadata,
      records: database.records
    });
    throw new Error(`Unexpected URL: ${url}`);
  });
  await networkFallback.context.loadVehicleDatabase();
  assert.equal(networkFallback.context.vehicleDatabaseLoaded, true);
  assert.equal(networkFallback.context.vehicleDatabaseSource, "network");
  assert.equal(networkFallback.context.vehicleDatabase.size, database.metadata.recordCount);

  const staleDatabase = structuredClone(database);
  staleDatabase.metadata.sourceDate = "2026-12-03T10:00:00Z";
  const staleNetwork = createContext(async url => {
    if (url === LOCAL_DATABASE_URL) return response(database);
    if (url === NETWORK_DATABASE_URL) return response(staleDatabase);
    throw new Error(`Unexpected URL: ${url}`);
  });
  await staleNetwork.context.loadVehicleDatabase();
  await new Promise(setImmediate);
  assert.equal(staleNetwork.context.vehicleDatabaseSource, "local");
  assert.match(staleNetwork.context.vehicleDatabaseLoadError, /starszą wersję/);

  const newerDatabase = structuredClone(database);
  newerDatabase.metadata.sourceDate = "2026-12-05T10:00:00Z";
  newerDatabase.records.find(record => record.vehicleCode === "9224").brand = "New official value";
  const networkUpdate = createContext(async url => {
    if (url === LOCAL_DATABASE_URL) return response(database);
    if (url === NETWORK_DATABASE_URL) return response(newerDatabase);
    throw new Error(`Unexpected URL: ${url}`);
  });
  await networkUpdate.context.loadVehicleDatabase();
  await new Promise(setImmediate);
  assert.equal(networkUpdate.context.vehicleDatabaseSource, "network");
  assert.equal(networkUpdate.context.getVehicleRecord({vehicleCode: "9224"}).brand, "New official value");
}

async function main() {
  assert.equal(database.metadata.schemaVersion, 1, "Local database schema version is required");
  assert.equal(database.metadata.recordCount, database.records.length);
  assert.equal(database.metadata.sourceUrl, NETWORK_DATABASE_URL);
  assert.ok(database.metadata.sourceDate, "Official source date must be retained");
  assert.ok(database.metadata.sourceGenerationDate, "Official generation date must be retained");
  assert.equal(database.metadata.duplicateNormalizedCodes.length, 0, "Official source contains duplicate normalized codes");

  const harness = createContext();
  const {context} = harness;
  assert.equal(context.normalizeVehicleCode(9224), "9224");
  assert.equal(context.normalizeVehicleCode(" 009224.0 "), "9224");
  assert.deepEqual(
    Array.from(context.getVehicleCodes({vehicleCode: "009224", fleet_number: 9224})),
    ["9224"],
    "String, numeric and zero-padded code aliases should normalize and deduplicate"
  );
  assert.deepEqual(
    Array.from(context.getVehicleCodes({vehicleCode: {pl: " 009224 "}})),
    ["9224"],
    "Localized code aliases should normalize"
  );
  assert.equal(
    context.getVehicleDataText("brand", {brand: "Mercedes"}, {manufacturer: "Volvo"}),
    "Mercedes",
    "Official ZTM values must take priority over live API values"
  );
  assert.equal(
    context.getVehicleDataText("brand", {}, {manufacturer: "Volvo"}),
    "Volvo",
    "Live API should fill a missing official field"
  );

  const localRecords = database.records;
  const index = context.buildVehicleDatabaseIndex(localRecords);
  assert.equal(index.byCode.size, localRecords.length, "Every local ZTM record must be indexed");
  assert.equal(index.ambiguousCodes.size, 0, "Local database must not contain ambiguous normalized codes");
  context.vehicleDatabase = index.byCode;
  context.vehicleDatabaseAmbiguousCodes = index.ambiguousCodes;
  const requiredFields = ["vehicleCode", "carrirer", "transportationType", "brand", "model", "productionYear"];
  const missingLocalFields = Object.fromEntries(requiredFields.map(field => [field, 0]));
  for (const record of localRecords) {
    const codes = Array.from(context.getVehicleCodes(record));
    assert.ok(codes.length, "Every local ZTM record must expose a vehicle code");
    for (const code of codes) {
      assert.equal(index.byCode.get(code), record, `ZTM record ${record.vehicleCode} must be indexed by ${code}`);
    }
    for (const field of requiredFields) {
      if (context.getVehicleFieldText(record, [field]) === "") missingLocalFields[field]++;
    }
    assert.equal(context.getVehicleRecord({vehicleCode: `00${record.vehicleCode}`}), record);
  }
  assert.deepEqual(missingLocalFields, database.metadata.missingFieldCounts);

  const collisions = context.buildVehicleDatabaseIndex([{vehicleCode: "0012"}, {vehicle_code: 12}]);
  assert.ok(collisions.ambiguousCodes.has("12"));
  assert.ok(!collisions.byCode.has("12"));
  context.vehicleDatabase = collisions.byCode;
  context.vehicleDatabaseAmbiguousCodes = collisions.ambiguousCodes;
  assert.equal(context.getVehicleRecord({vehicleCode: "12"}), null);
  assert.equal(context.getVehicleRecordMatch({vehicleCode: "12"}).reason, "ambiguous_official_code");
  const conflictingAliases = context.buildVehicleDatabaseIndex([
    {vehicleCode: "100", brand: "A"},
    {vehicleCode: "200", brand: "B"}
  ]);
  context.vehicleDatabase = conflictingAliases.byCode;
  context.vehicleDatabaseAmbiguousCodes = conflictingAliases.ambiguousCodes;
  assert.equal(context.getVehicleRecord({vehicleCode: "100", fleetNo: "200"}), null);
  assert.equal(context.getVehicleRecordMatch({vehicleCode: "100", fleetNo: "200"}).reason, "conflicting_code_aliases");

  context.vehicleDatabase = index.byCode;
  context.vehicleDatabaseAmbiguousCodes = index.ambiguousCodes;
  const record9224 = context.getVehicleRecord({vehicleCode: "9224"});
  assert.ok(record9224, "Vehicle 9224 must exist in the local official database");
  assert.equal(record9224.carrirer, "PKS Gdańsk");
  assert.equal(record9224.transportationType, "Autobus");
  assert.equal(record9224.brand, "Mercedes");
  assert.equal(record9224.model, "Citaro C2 G");
  assert.equal(String(record9224.productionYear), "2026");

  const apiResponse = await fetch(API_URL, {cache: "no-store"});
  assert.ok(apiResponse.ok, `Live API returned HTTP ${apiResponse.status}`);
  const api = await apiResponse.json();
  assert.ok(Array.isArray(api.vehicles) && api.vehicles.length, "Live API has no vehicle array");

  const missingFieldCounts = {operator: 0, brand: 0, model: 0, productionYear: 0};
  const matchedMissingFieldCounts = {operator: 0, brand: 0, model: 0, productionYear: 0};
  const fallbackCounts = {operator: 0, brand: 0, model: 0, productionYear: 0};
  const unmatched = [];
  const vehicles = [];
  const liveCodes = new Set();
  let liveAliasCount = 0;
  for (const vehicle of api.vehicles) {
    const fleetNumber = context.getVehicleFleetNumber(vehicle);
    const codes = Array.from(context.getVehicleCodes(vehicle));
    const normalizedCode = context.normalizeVehicleCode(fleetNumber);
    assert.ok(normalizedCode, `Live vehicle ${vehicle.vehicleId || "(no id)"} has no fleet code`);
    liveCodes.add(normalizedCode);
    if (codes.length > 1) liveAliasCount++;
    const match = context.getVehicleRecordMatch(vehicle);
    const record = match.record;
    const fields = fieldSources(context, record, vehicle);
    const missing = Object.entries(fields).filter(([, field]) => field.source === "missing").map(([key]) => key);
    for (const key of missing) {
      missingFieldCounts[key]++;
      if (record) matchedMissingFieldCounts[key]++;
    }
    for (const [key, field] of Object.entries(fields)) {
      if (field.source === "liveApi") fallbackCounts[key]++;
    }
    if (!record) {
      unmatched.push({
        vehicleCode: fleetNumber,
        normalizedCode,
        route: context.getVehicleRoute(vehicle),
        direction: context.getVehicleDirection(vehicle),
        service: context.getVehicleService(vehicle),
        matchReason: match.reason,
        missingFields: missing,
        officialRecordUrl: `${database.metadata.sourcePageUrl}/${encodeURIComponent(fleetNumber)}`
      });
    }
    vehicles.push({
      vehicleCode: fleetNumber,
      normalizedCode,
      route: context.getVehicleRoute(vehicle),
      direction: context.getVehicleDirection(vehicle),
      service: context.getVehicleService(vehicle),
      ztmMatch: Boolean(record),
      matchedZtmCode: record ? Array.from(context.getVehicleCodes(record)) : [],
      fields
    });
  }

  const live9224 = api.vehicles.find(vehicle =>
    context.normalizeVehicleCode(context.getVehicleFleetNumber(vehicle)) === "9224"
  );
  assert.ok(live9224, "Live API must include vehicle 9224 for its field-level regression");
  assert.equal(context.getVehicleRecord(live9224), record9224);
  assert.equal(context.getVehicleRoute(live9224), "T8");
  assert.equal(context.getVehicleType(live9224, record9224), "Autobus");
  assert.equal(context.getVehicleOperator(live9224, record9224), "PKS Gdańsk");
  assert.equal(context.getVehicleBrand(record9224, live9224), "Mercedes");
  assert.equal(context.getVehicleModel(record9224, live9224), "Citaro C2 G");
  assert.equal(context.getVehicleProductionYear(record9224, live9224), "2026");
  assert.equal(context.getVehicleService(live9224), "808-05");
  assert.equal(context.getVehicleType({routeShortName: "M32", vehicleType: "Metrowóz"}), "Metrobus");
  assert.equal(context.getVehicleType({routeShortName: "T8"}), "Autobus zastępczy");

  await verifyOfflineLoading();

  const summary = {
    capturedAt: new Date().toISOString(),
    sources: {
      localDatabase: "data/ztm-vehicle-database.json",
      officialDatabase: database.metadata.sourceUrl,
      officialSourceDate: database.metadata.sourceDate,
      officialGenerationDate: database.metadata.sourceGenerationDate,
      databaseVersion: database.metadata.databaseVersion,
      liveApi: API_URL,
      liveApiLastUpdate: api.lastUpdate || null
    },
    localDatabase: {
      records: localRecords.length,
      indexedCodes: index.byCode.size,
      duplicateNormalizedCodes: Array.from(index.ambiguousCodes),
      missingRequiredFields: missingLocalFields,
      normalizedCodeRepairs: database.metadata.normalizedCodeRepairs,
      optionalFieldCounts: {
        length: localRecords.filter(record => record.length !== undefined).length,
        driveType: localRecords.filter(record => record.driveType !== undefined).length,
        url: localRecords.filter(record => record.url !== undefined).length
      }
    },
    totals: {
      liveVehicles: api.vehicles.length,
      distinctLiveFleetCodes: liveCodes.size,
      liveVehiclesWithMultipleCodeAliases: liveAliasCount,
      matchedLiveVehicles: api.vehicles.length - unmatched.length,
      unmatchedLiveVehicles: unmatched.length,
      matchRatePercent: Number(((api.vehicles.length - unmatched.length) / api.vehicles.length * 100).toFixed(2))
    },
    unmatchedByReason: unmatched.reduce((counts, vehicle) => {
      counts[vehicle.matchReason] = (counts[vehicle.matchReason] || 0) + 1;
      return counts;
    }, {}),
    missingFieldsAcrossLiveVehicles: missingFieldCounts,
    missingFieldsAmongZtmMatchedVehicles: matchedMissingFieldCounts,
    valuesFilledFromLiveApi: fallbackCounts,
    unmatched,
    vehicles
  };

  const reportPath = process.argv[2];
  if (reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(reportPath)), {recursive: true});
    fs.writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  }
  console.log(JSON.stringify({
    sources: summary.sources,
    localDatabase: summary.localDatabase,
    totals: summary.totals,
    unmatchedByReason: summary.unmatchedByReason,
    missingFieldsAcrossLiveVehicles: missingFieldCounts,
    missingFieldsAmongZtmMatchedVehicles: matchedMissingFieldCounts,
    valuesFilledFromLiveApi: fallbackCounts,
    unmatched
  }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
