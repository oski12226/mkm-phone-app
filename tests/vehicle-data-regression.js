const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const API_URL = "https://gdansk-transport-api.oskarflis106.workers.dev/";
const ZTM_URL = "https://files.cloudgdansk.pl/d/otwarte-dane/ztm/baza-pojazdow.json?v=2";
const ZTM_PAGE_URL = "https://ztm.gda.pl/ztm/baza-pojazdow";
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const helperStart = html.indexOf("function normalizeVehicleCode(value) {");
const helperEnd = html.indexOf("\nconst MAP_FILTERS=[", helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, "Could not locate vehicle helpers in index.html");

const context = vm.createContext({
  vehicleDatabase: new Map(),
  vehicleDatabaseAmbiguousCodes: new Set(),
  Date
});
vm.runInContext(html.slice(helperStart, helperEnd), context, {filename: "index.html vehicle helpers"});

function assertEqual(actual, expected, message) {
  assert.equal(actual, expected, message);
}

function fieldSources(record, vehicle) {
  const resolved = {
    operator: context.getVehicleOperator(vehicle, record),
    brand: context.getVehicleBrand(record, vehicle),
    model: context.getVehicleModel(record, vehicle),
    productionYear: context.getVehicleProductionYear(record, vehicle)
  };
  const official = {
    operator: context.getVehicleDataText("operator", record, null),
    brand: context.getVehicleDataText("brand", record, null),
    model: context.getVehicleDataText("model", record, null),
    productionYear: context.getVehicleDataText("productionYear", record, null)
  };
  const liveApi = {
    operator: context.getVehicleDataText("operator", null, vehicle),
    brand: context.getVehicleDataText("brand", null, vehicle),
    model: context.getVehicleDataText("model", null, vehicle),
    productionYear: context.getVehicleDataText("productionYear", null, vehicle)
  };
  const fields = {};
  for (const key of Object.keys(resolved)) {
    fields[key] = {
      value: resolved[key] === "Nie podano" ? "Nie podano" : resolved[key] || "Nie podano",
      source: official[key] ? "ztm" : liveApi[key] ? "liveApi" : "missing"
    };
  }
  return fields;
}

async function main() {
  assertEqual(context.normalizeVehicleCode(9224), "9224", "Numeric fleet codes should normalize");
  assertEqual(context.normalizeVehicleCode(" 009224.0 "), "9224", "Zero-padded numeric strings should normalize");
  assert.deepEqual(
    Array.from(context.getVehicleCodes({vehicleCode: "009224", fleet_number: 9224})),
    ["9224"],
    "All code aliases should normalize and deduplicate"
  );
  assert.deepEqual(
    Array.from(context.getVehicleCodes({vehicleCode: {pl: " 009224 "}})),
    ["9224"],
    "Localized code values should use the supported language fallback"
  );
  assertEqual(
    context.getVehicleDataText("brand", {brand: "Mercedes"}, {manufacturer: "Volvo"}),
    "Mercedes",
    "Official ZTM values must take priority over live API values"
  );
  assertEqual(
    context.getVehicleDataText("brand", {}, {manufacturer: "Volvo"}),
    "Volvo",
    "Live API should fill a missing official value"
  );
  const collisions = context.buildVehicleDatabaseIndex([{vehicleCode: "0012"}, {vehicle_code: 12}]);
  assert.ok(collisions.ambiguousCodes.has("12"), "Conflicting records must be diagnosed as ambiguous");
  assert.ok(!collisions.byCode.has("12"), "Ambiguous identifiers must not select an arbitrary record");
  context.vehicleDatabase = collisions.byCode;
  context.vehicleDatabaseAmbiguousCodes = collisions.ambiguousCodes;
  assert.equal(context.getVehicleRecord({vehicleCode: "12"}), null, "Ambiguous vehicle codes must not match");
  const aliasIndex = context.buildVehicleDatabaseIndex([{vehicle_code: 9224, brand: "Mercedes"}]);
  context.vehicleDatabase = aliasIndex.byCode;
  context.vehicleDatabaseAmbiguousCodes = aliasIndex.ambiguousCodes;
  assert.equal(
    context.getVehicleRecord({fleetNo: "0009224"}).brand,
    "Mercedes",
    "Live and official records should match across code-field aliases"
  );

  const [apiResponse, ztmResponse] = await Promise.all([fetch(API_URL), fetch(ZTM_URL)]);
  assert.ok(apiResponse.ok, `Live API returned HTTP ${apiResponse.status}`);
  assert.ok(ztmResponse.ok, `Official ZTM JSON returned HTTP ${ztmResponse.status}`);
  const [api, ztm] = await Promise.all([apiResponse.json(), ztmResponse.json()]);
  assert.ok(Array.isArray(api.vehicles) && api.vehicles.length, "Live API has no vehicle array");
  const ztmRecords = Array.isArray(ztm.results) ? ztm.results : Array.isArray(ztm.vehicles) ? ztm.vehicles : ztm;
  assert.ok(Array.isArray(ztmRecords), "Official ZTM JSON has an unsupported shape");

  const index = context.buildVehicleDatabaseIndex(ztmRecords);
  context.vehicleDatabase = index.byCode;
  context.vehicleDatabaseAmbiguousCodes = index.ambiguousCodes;

  const missingFieldCounts = {operator: 0, brand: 0, model: 0, productionYear: 0};
  const matchedMissingFieldCounts = {operator: 0, brand: 0, model: 0, productionYear: 0};
  const fallbackCounts = {operator: 0, brand: 0, model: 0, productionYear: 0};
  const unmatched = [];
  const vehicles = [];
  const allCodes = new Set();
  for (const vehicle of api.vehicles) {
    const fleetNumber = context.getVehicleFleetNumber(vehicle);
    const codes = Array.from(context.getVehicleCodes(vehicle));
    const canonicalCode = context.normalizeVehicleCode(fleetNumber);
    assert.ok(canonicalCode, `Live vehicle ${vehicle.vehicleId || "(no id)"} has no fleet code`);
    allCodes.add(canonicalCode);
    const record = context.getVehicleRecord(vehicle);
    const fields = fieldSources(record, vehicle);
    const missing = Object.entries(fields).filter(([, field]) => field.source === "missing").map(([key]) => key);
    for (const key of missing) {
      missingFieldCounts[key]++;
      if (record) matchedMissingFieldCounts[key]++;
    }
    for (const [key, field] of Object.entries(fields)) {
      if (field.source === "liveApi") fallbackCounts[key]++;
      if (record) assert.notEqual(field.source, "missing", `${canonicalCode} has no resolved ${key}`);
    }
    if (!record) {
      unmatched.push({
        vehicleCode: fleetNumber,
        normalizedCode: canonicalCode,
        route: context.getVehicleRoute(vehicle),
        direction: context.getVehicleDirection(vehicle),
        service: context.getVehicleService(vehicle),
        missingFields: missing,
        reason: index.ambiguousCodes.has(canonicalCode)
          ? "ambiguous_code_in_official_data"
          : "not_found_in_current_official_json",
        officialRecordUrl: `${ZTM_PAGE_URL}/${encodeURIComponent(fleetNumber)}`
      });
    }
    vehicles.push({
      vehicleCode: fleetNumber,
      normalizedCode: canonicalCode,
      route: context.getVehicleRoute(vehicle),
      direction: context.getVehicleDirection(vehicle),
      service: context.getVehicleService(vehicle),
      ztmMatch: Boolean(record),
      matchedZtmCode: record ? context.getVehicleCodes(record) : [],
      fields
    });
  }

  const officialPageChecks = await Promise.all(unmatched.map(async vehicle => {
    try {
      const response = await fetch(vehicle.officialRecordUrl);
      const body = await response.text();
      return {
        vehicleCode: vehicle.vehicleCode,
        httpStatus: response.status,
        responseContainsFleetCode: body.includes(vehicle.vehicleCode),
        diagnostic: body.includes(vehicle.vehicleCode)
          ? "Official detail page includes the fleet code; the JSON remains the source for attributes."
          : "Official detail URL returns no server-rendered record for this fleet code."
      };
    } catch (error) {
      return {
        vehicleCode: vehicle.vehicleCode,
        httpStatus: null,
        diagnostic: `Official detail page could not be checked: ${error.message}`
      };
    }
  }));
  unmatched.forEach(vehicle => {
    vehicle.officialPageCheck = officialPageChecks.find(check => check.vehicleCode === vehicle.vehicleCode);
  });

  const bus9224 = api.vehicles.find(vehicle => context.normalizeVehicleCode(context.getVehicleFleetNumber(vehicle)) === "9224");
  assert.ok(bus9224, "Live API no longer contains vehicle 9224");
  const record9224 = context.getVehicleRecord(bus9224);
  assert.ok(record9224, "Vehicle 9224 must match an official ZTM record");
  assertEqual(context.getVehicleRoute(bus9224), "T8", "Vehicle 9224 route changed unexpectedly");
  assertEqual(context.getVehicleType(bus9224, record9224), "Autobus", "Vehicle 9224 type must come from ZTM");
  assertEqual(context.getVehicleOperator(bus9224, record9224), "PKS Gdańsk", "Vehicle 9224 operator mismatch");
  assertEqual(context.getVehicleBrand(record9224, bus9224), "Mercedes", "Vehicle 9224 brand mismatch");
  assertEqual(context.getVehicleModel(record9224, bus9224), "Citaro C2 G", "Vehicle 9224 model mismatch");
  assertEqual(context.getVehicleProductionYear(record9224, bus9224), "2026", "Vehicle 9224 production year mismatch");
  assertEqual(context.getVehicleService(bus9224), "808-05", "Vehicle 9224 service mismatch");
  assertEqual(context.getVehicleType({routeShortName: "M32", vehicleType: "Metrowóz"}), "Metrobus", "M32 must remain Metrobus");
  assertEqual(context.getVehicleType({routeShortName: "T8"}), "Autobus zastępczy", "Unmatched T8 fallback must not become a tram");

  const summary = {
    capturedAt: new Date().toISOString(),
    sources: {
      liveApi: API_URL,
      liveApiLastUpdate: api.lastUpdate || null,
      ztmJson: ZTM_URL,
      ztmSourceDate: ztm.metadata?.sourceDate || null,
      ztmGenerationDate: ztm.metadata?.generationDate || null
    },
    totals: {
      liveVehicles: api.vehicles.length,
      distinctLiveFleetCodes: allCodes.size,
      ztmRecords: ztmRecords.length,
      indexedZtmCodes: index.byCode.size,
      ambiguousZtmCodes: Array.from(index.ambiguousCodes),
      matchedLiveVehicles: api.vehicles.length - unmatched.length,
      unmatchedLiveVehicles: unmatched.length,
      matchRatePercent: Number(((api.vehicles.length - unmatched.length) / api.vehicles.length * 100).toFixed(2))
    },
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
    totals: summary.totals,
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
