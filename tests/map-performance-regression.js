"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {performance} = require("node:perf_hooks");
const polishTextCollator = new Intl.Collator("pl",{numeric:true,sensitivity:"base"});
const comparePolishText = (a,b) => polishTextCollator.compare(String(a ?? ""),String(b ?? ""));

const ITERATIONS = 20;
const WARMUP_RUNS = 3;
const VEHICLE_COUNT = 219;
const STOP_COUNT = 1000;
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
assert.match(html, /<b id="appVersion">1\.1<\/b>/, "The information page should display app version 1.1");

function extractSection(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Could not locate ${startMarker}`);
  return html.slice(start, end);
}

const updateMapSource = extractSection("function updateMap() {", "\n/* PRZYSTANKI I ODJAZDY */");
const stopRenderingSource = extractSection("const STOP_CLUSTER_DISTANCE =", "\nfunction searchStops()");
const listRenderingSource = extractSection("function setElementText(element,value) {", "\nfunction renderVehicles()");
const mapFilterSource = extractSection("const MAP_FILTERS=[", "\nfunction formatActiveVehicleCount");
const gtfsShapeReaderSource = extractSection("async function readGtfsShapes(file) {", "\nasync function loadGtfs()");

function makeBounds(south, north, west, east) {
  return {
    getSouth: () => south,
    getNorth: () => north,
    getWest: () => west,
    getEast: () => east,
    pad(amount) {
      const latPadding = (north - south) * amount;
      const lonPadding = (east - west) * amount;
      return makeBounds(south - latPadding, north + latPadding, west - lonPadding, east + lonPadding);
    },
    contains(value) {
      const lat = Number(value.lat ?? value[0]);
      const lon = Number(value.lng ?? value.lon ?? value[1]);
      return lat >= south && lat <= north && lon >= west && lon <= east;
    }
  };
}

function makeHarness() {
  const counters = {
    vehicleMarkerCreates: 0,
    stopMarkerCreates: 0,
    setLatLng: 0,
    mapLayerAdds: 0,
    mapLayerRemoves: 0,
    stopLayerClears: 0,
    stopLayerAdds: 0,
    stopLayerRemoves: 0,
    fitBounds: 0,
    setView: 0,
    departures: 0,
    selectedVehicles: 0
  };
  const mapLayers = new Set();
  let zoom = 12;
  let bounds = makeBounds(54.1, 54.6, 18.0, 19.0);
  const mapSize = {x: 1200, y: 800};

  const map = {
    addLayer(layer) {
      mapLayers.add(layer);
      counters.mapLayerAdds++;
      return this;
    },
    removeLayer(layer) {
      if (mapLayers.delete(layer)) counters.mapLayerRemoves++;
      return this;
    },
    hasLayer(layer) {
      return mapLayers.has(layer);
    },
    getBounds: () => bounds,
    getZoom: () => zoom,
    getMaxZoom: () => 19,
    getSize: () => mapSize,
    latLngToContainerPoint(value) {
      const lat = Number(value[0]);
      const lon = Number(value[1]);
      return {
        x: ((lon - bounds.getWest()) / (bounds.getEast() - bounds.getWest())) * mapSize.x,
        y: ((bounds.getNorth() - lat) / (bounds.getNorth() - bounds.getSouth())) * mapSize.y
      };
    },
    containerPointToLatLng(point) {
      return {
        lat: bounds.getNorth() - (point.y / mapSize.y) * (bounds.getNorth() - bounds.getSouth()),
        lng: bounds.getWest() + (point.x / mapSize.x) * (bounds.getEast() - bounds.getWest())
      };
    },
    fitBounds(_value, options) {
      counters.fitBounds++;
      zoom = Math.max(zoom, options?.maxZoom || zoom);
      return this;
    },
    setView(_value, nextZoom) {
      counters.setView++;
      zoom = nextZoom;
      return this;
    }
  };

  function toLatLng(value) {
    if (Array.isArray(value)) return {lat: Number(value[0]), lng: Number(value[1])};
    return {lat: Number(value.lat), lng: Number(value.lng ?? value.lon)};
  }

  function makeMarker(position, options = {}) {
    const isStop = options.zIndexOffset === -1000;
    if (isStop) counters.stopMarkerCreates++;
    else counters.vehicleMarkerCreates++;
    return {
      options,
      _latLng: toLatLng(position),
      _events: {},
      addTo(layer) {
        if (layer === map) map.addLayer(this);
        else layer.addLayer(this);
        return this;
      },
      on(eventName, callback) {
        this._events[eventName] = callback;
        return this;
      },
      bindPopup() {
        return this;
      },
      setPopupContent() {
        return this;
      },
      openPopup() {
        return this;
      },
      setZIndexOffset(value) {
        this.options.zIndexOffset = value;
        return this;
      },
      getLatLng() {
        return this._latLng;
      },
      setLatLng(value) {
        this._latLng = toLatLng(value);
        counters.setLatLng++;
        return this;
      },
      setIcon(icon) {
        this.options.icon = icon;
        return this;
      }
    };
  }

  const stopLayer = {
    layers: new Set(),
    addTo(targetMap) {
      targetMap.addLayer(this);
      return this;
    },
    clearLayers() {
      this.layers.clear();
      counters.stopLayerClears++;
      return this;
    },
    addLayer(layer) {
      this.layers.add(layer);
      counters.stopLayerAdds++;
      return this;
    },
    removeLayer(layer) {
      if (this.layers.delete(layer)) counters.stopLayerRemoves++;
      return this;
    },
    hasLayer(layer) {
      return this.layers.has(layer);
    }
  };

  const elements = new Map([
    ["mapCount", {textContent: ""}],
    ["mapFilterCount", {textContent: ""}],
    ["clearMapFilters", {disabled: true}]
  ]);
  const context = vm.createContext({
    mapReady: true,
    map,
    vehicles: [],
    markers: {},
    vehicleIconCache: new Map(),
    MAX_VEHICLE_ICON_CACHE: 160,
    VEHICLE_VIEWPORT_PADDING: 0.18,
    MAX_STOP_MARKER_ICON_CACHE: 32,
    STOP_GRID_LAT_SIZE: 0.025,
    STOP_GRID_LON_SIZE: 0.035,
    getMapFilteredVehicles: () => context.vehicles,
    getPosition: vehicle => [vehicle.latitude, vehicle.longitude],
    getId: vehicle => String(vehicle.id),
    getVehicleType: vehicle => vehicle.type,
    getVehicleRoute: vehicle => vehicle.route,
    formatActiveVehicleCount: count => `${count} vehicles`,
    updateMapFilterCount() {},
    selectVehicle() {
      counters.selectedVehicles++;
    },
    showStopDepartures() {
      counters.departures++;
    },
    $: id => elements.get(id),
    L: {
      divIcon: options => options,
      marker: makeMarker,
      layerGroup: () => stopLayer,
      latLngBounds(locations) {
        return {
          getCenter: () => locations[0]
        };
      }
    },
    gtfsLoaded: true,
    gtfs: {stops: []},
    stopMarkers: new Map(),
    stopClusterMarkers: new Map(),
    stopSpatialIndex: null,
    stopSpatialIndexSource: null,
    stopMarkerIconCache: new Map(),
    stopLayer: null,
    stopMarkerRenderFrame: null,
    requestAnimationFrame: callback => {
      callback();
      return 1;
    },
    cancelAnimationFrame() {},
    counters
  });

  vm.runInContext(`${updateMapSource}\n${stopRenderingSource}`, context, {
    filename: "index.html map rendering functions"
  });
  return {context, counters, map, mapLayers, stopLayer, setZoom(value) {
    zoom = value;
    bounds = value >= 19
      ? makeBounds(54.25, 54.4, 18.45, 18.54)
      : makeBounds(54.1, 54.6, 18.0, 19.0);
  }};
}

function makeListHarness() {
  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName;
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.textContent = "";
      this.value = "";
      this._classes = new Set();
      this.classList = {
        add: (...names) => names.forEach(name => this._classes.add(name)),
        remove: (...names) => names.forEach(name => this._classes.delete(name)),
        contains: name => this._classes.has(name),
        toggle: (name, force) => {
          const enabled = force === undefined ? !this._classes.has(name) : Boolean(force);
          if (enabled) this._classes.add(name);
          else this._classes.delete(name);
          return enabled;
        }
      };
    }

    set className(value) {
      this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
    }

    get className() {
      return [...this._classes].join(" ");
    }

    get firstElementChild() {
      return this.children[0] || null;
    }

    get lastElementChild() {
      return this.children[this.children.length - 1] || null;
    }

    addEventListener(name, callback) {
      const callbacks = this.listeners.get(name) || [];
      callbacks.push(callback);
      this.listeners.set(name, callbacks);
    }

    append(...elements) {
      elements.forEach(element => this.appendChild(element));
    }

    appendChild(element) {
      if (element.parentNode) element.remove();
      this.children.push(element);
      element.parentNode = this;
      return element;
    }

    insertBefore(element, reference) {
      if (element === reference) return element;
      if (element.parentNode) element.remove();
      const index = reference ? this.children.indexOf(reference) : -1;
      if (index < 0) this.children.push(element);
      else this.children.splice(index, 0, element);
      element.parentNode = this;
      return element;
    }

    replaceChildren(...elements) {
      this.children.forEach(element => { element.parentNode = null; });
      this.children = [];
      this.append(...elements);
    }

    remove() {
      if (!this.parentNode) return;
      const siblings = this.parentNode.children;
      const index = siblings.indexOf(this);
      if (index >= 0) siblings.splice(index, 1);
      this.parentNode = null;
    }
  }

  const elements = new Map([
    ["search", new FakeElement("input")],
    ["vehicleList", new FakeElement("div")],
    ["count", new FakeElement("div")]
  ]);
  const context = vm.createContext({
    vehicles: makeVehicles(),
    vehiclesRevision: 1,
    vehicleDatabaseRevision: 0,
    vehicleDatabaseLoaded: true,
    renderedListKeys: new Map(),
    vehicleElementsByList: new Map(),
    selectedVehicle: null,
    vehicleSortMode: "line",
    comparePolishText,
    getMapFilterSignature: () => "",
    getMapFilteredVehicles: () => context.vehicles,
    getId: vehicle => vehicle.id,
    getVehicleRecord: () => null,
    getVehicleRoute: vehicle => vehicle.route,
    getVehicleDirection: vehicle => vehicle.direction || "Letnica",
    getVehicleFleetNumber: vehicle => vehicle.fleetNumber || vehicle.id,
    getVehicleService: vehicle => vehicle.service || "",
    getVehicleType: vehicle => vehicle.type,
    getVehicleOperator: () => "Operator",
    getVehicleBrand: () => "",
    getVehicleModel: () => "",
    getDelay: vehicle => Number(vehicle.delay) || 0,
    delayLabel: vehicle => `${Number(vehicle.delay) || 0} s`,
    selectVehicle() {},
    $: id => elements.get(id),
    document: {createElement: tagName => new FakeElement(tagName)}
  });
  vm.runInContext(listRenderingSource, context, {filename: "index.html vehicle list functions"});
  return {context, elements};
}

function makeVehicles() {
  return Array.from({length: VEHICLE_COUNT}, (_, index) => ({
    id: `vehicle-${index}`,
    latitude: 54.2 + ((index * 17) % 300) / 1000,
    longitude: 18.35 + ((index * 29) % 600) / 1000,
    route: String(100 + index % 90),
    type: index % 5 === 0 ? "Tramwaj" : "Autobus"
  }));
}

function makeStops(count) {
  return Array.from({length: count}, (_, index) => ({
    stop_id: `stop-${index}`,
    stop_name: `Gdańsk przystanek ${index}`,
    stop_lat: (54.18 + (index % 50) * 0.004).toFixed(6),
    stop_lon: (18.42 + Math.floor(index / 50) * 0.006).toFixed(6)
  }));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function measure(fn) {
  for (let index = 0; index < WARMUP_RUNS; index++) fn(index);
  const samples = [];
  for (let index = 0; index < ITERATIONS; index++) {
    const start = performance.now();
    fn(index + WARMUP_RUNS);
    samples.push(performance.now() - start);
  }
  return Number(median(samples).toFixed(3));
}

function verifyStopClustering(context, harness) {
  const sample = [
    {stop_id: "near-a", stop_lat: "54.3000", stop_lon: "18.6000"},
    {stop_id: "near-b", stop_lat: "54.3001", stop_lon: "18.6001"},
    {stop_id: "far", stop_lat: "54.3500", stop_lon: "18.6500"}
  ];
  const clusters = context.clusterVisibleStops(
    sample,
    {south: 54.1, north: 54.6, west: 18, east: 19},
    (lat, lon) => ({x: lon * 1000, y: lat * 1000}),
    48
  );
  assert.equal(clusters.length, 2, "Nearby stops should form a cluster while distant stops stay separate");
  assert.equal(clusters.find(cluster => cluster.stops.length > 1).stops.length, 2);

  context.gtfs.stops = sample;
  context.stopLayer = null;
  harness.setZoom(12);
  context.renderStopMarkers();
  const clusterMarker = [...harness.stopLayer.layers].find(marker => marker.options.icon?.html?.includes("stop-cluster-number"));
  assert.ok(clusterMarker, "Cluster marker should render");
  assert.match(clusterMarker.options.icon.html, /🚏/);
  assert.match(clusterMarker.options.icon.html, />2</);
  const markerCreatesBeforeRepeat = harness.counters.stopMarkerCreates;
  context.renderStopMarkers();
  assert.equal(harness.counters.stopMarkerCreates, markerCreatesBeforeRepeat, "Unchanged viewport should reuse stop markers");
  assert.ok(harness.stopLayer.layers.has(clusterMarker), "Cluster marker should remain mounted across identical renders");
  clusterMarker._events.click();
  assert.ok(harness.counters.fitBounds > 0, "Clicking a cluster should zoom the map");

  context.gtfs.stops = [sample[2]];
  context.renderStopMarkers();
  const singleMarker = [...harness.stopLayer.layers][0];
  assert.match(singleMarker.options.icon.html, /🚏/);
  singleMarker._events.click();
  assert.ok(harness.counters.departures > 0, "Clicking a single stop should show departures");
}

function verifyVehicleListReuse() {
  const {context,elements}=makeListHarness();
  context.renderList("search","vehicleList","count");
  const cache=context.vehicleElementsByList.get("vehicleList");
  const element=cache.get("vehicle-0");
  assert.ok(element, "Initial list render should create each vehicle once");
  const initialCount=cache.size;
  context.vehicles[0].speed=18;
  context.vehiclesRevision++;
  context.renderList("search","vehicleList","count");
  assert.equal(cache.size,initialCount);
  assert.equal(cache.get("vehicle-0"),element, "New feed data should reuse the existing vehicle element");
  assert.match(element._vehicleFields.meta.textContent,/18 km\/h/);
  assert.equal(element.listeners.get("click").length,1, "Feed updates should not add duplicate click handlers");
  context.selectedVehicle="vehicle-0";
  context.vehiclesRevision++;
  context.renderList("search","vehicleList","count");
  assert.ok(element.classList.contains("selected"), "Existing list elements should reflect vehicle selection");
  assert.equal(elements.get("count").textContent,"219 wyników");
  context.vehicles=[
    {id:"line-10",route:"10",direction:"Letnica",fleetNumber:"10",type:"Autobus"},
    {id:"line-2",route:"2",direction:"Letnica",fleetNumber:"2",type:"Autobus"}
  ];
  context.vehiclesRevision++;
  context.renderList("search","vehicleList","count");
  assert.deepEqual(
    elements.get("vehicleList").children.map(item=>item._vehicleFields.line.textContent),
    ["2","10"],
    "Numeric-aware line sorting should preserve natural route order"
  );
}

function measureVehicleListRendering() {
  const {context}=makeListHarness();
  return measure(()=>{
    context.vehiclesRevision++;
    context.renderList("search","vehicleList","count");
  });
}

function verifyMapFilterCache() {
  const vehicles=[
    {id:"9224",route:"T8",direction:"Stogi",type:"Autobus",operator:"PKS Gdańsk"},
    {id:"9001",route:"T8",direction:"Stogi",type:"Tramwaj",operator:"GAiT"},
    {id:"149-01",route:"149",direction:"Letnica",type:"Autobus",operator:"PKS Gdańsk"}
  ];
  const controls=new Map([
    ["mapFilterLine",{value:""}],
    ["mapFilterDirection",{value:""}],
    ["mapFilterType",{value:""}],
    ["mapFilterOperator",{value:""}]
  ]);
  const context=vm.createContext({
    vehicles,
    vehiclesRevision:1,
    vehicleDatabaseRevision:0,
    comparePolishText,
    mapFilteredVehiclesCacheKey:"",
    mapFilteredVehiclesCache:[],
    getVehicleRoute:vehicle=>vehicle.route,
    getVehicleDirection:vehicle=>vehicle.direction,
    getVehicleType:vehicle=>vehicle.type,
    getVehicleOperator:vehicle=>vehicle.operator,
    normalizeVehicleText:value=>String(value??"").trim(),
    $:id=>controls.get(id)
  });
  vm.runInContext(mapFilterSource,context,{filename:"index.html map filter functions"});
  const all=context.getMapFilteredVehicles();
  assert.equal(all.length,3);
  assert.equal(context.getMapFilteredVehicles(),all,"Unchanged filters and feed should reuse the filtered fleet");
  assert.deepEqual(
    Array.from(context.getMapFilterValues({getValue:vehicle=>vehicle.route})),
    ["149","T8"],
    "Map filter options should retain sorted unique routes"
  );
  controls.get("mapFilterLine").value="T8";
  controls.get("mapFilterDirection").value="Stogi";
  controls.get("mapFilterType").value="Autobus";
  controls.get("mapFilterOperator").value="PKS Gdańsk";
  const filtered=context.getMapFilteredVehicles();
  assert.equal(filtered.length,1,"Map filters should combine line, direction, type and operator");
  assert.equal(filtered[0].id,"9224");
  vehicles[0].route="149";
  context.vehiclesRevision++;
  assert.notEqual(context.getMapFilteredVehicles(),filtered,"A new feed revision should invalidate filter results");
  context.vehicles=[{route:"10"},{route:"2"}];
  context.vehiclesRevision++;
  assert.deepEqual(
    Array.from(context.getMapFilterValues({getValue:vehicle=>vehicle.route})),
    ["2","10"],
    "Numeric-aware sorting should also preserve natural map-filter order"
  );
}

async function verifyGtfsShapeStreaming() {
  const context=vm.createContext({});
  vm.runInContext(gtfsShapeReaderSource,context,{filename:"index.html GTFS shape reader"});
  const csv="shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\r\nA,54.1,18.1,2\r\nB,54.2,18.2,1\r\nA,54.0,18.0,1";
  const listeners={};
  const file={
    internalStream() {
      return {
        on(eventName,callback) {
          listeners[eventName]=callback;
          return this;
        },
        pause() {},
        resume() {
          listeners.data(csv.slice(0,42));
          listeners.data(csv.slice(42));
          listeners.end();
        }
      };
    }
  };
  const shapes=await context.readGtfsShapes(file);
  assert.equal(shapes.size,2);
  assert.equal(Array.from(shapes.get("A"),point=>point.sequence).join(","),"1,2","Shape points should be sorted after streaming");
  assert.equal((await context.readGtfsShapes(null)).size,0,"Missing shapes should yield an empty index");
}

async function main() {
  const harness = makeHarness();
  const {context, counters} = harness;
  context.vehicles = makeVehicles();
  context.gtfs.stops = makeStops(STOP_COUNT);
  verifyStopClustering(context, harness);
  verifyVehicleListReuse();
  verifyMapFilterCache();
  await verifyGtfsShapeStreaming();

  const vehicleListMedianMs=measureVehicleListRendering();
  context.gtfs.stops = makeStops(STOP_COUNT);
  const indexedStops=context.getStopsInBounds({south:54.3,north:54.35,west:18.45,east:18.5});
  const bruteForceStops=context.gtfs.stops.filter(stop=>
    Number(stop.stop_lat)>=54.3 && Number(stop.stop_lat)<=54.35 &&
    Number(stop.stop_lon)>=18.45 && Number(stop.stop_lon)<=18.5
  );
  const indexedIds=new Set(indexedStops.map(stop=>stop.stop_id));
  assert.ok(bruteForceStops.every(stop=>indexedIds.has(stop.stop_id)),"Spatial index should include every in-bounds stop");
  const visibleClusters=context.clusterVisibleStops(indexedStops,
    {south:54.3,north:54.35,west:18.45,east:18.5},()=>({x:0,y:0}),0);
  assert.equal(visibleClusters.flatMap(cluster=>cluster.stops).map(stop=>stop.stop_id).sort().join("|"),
    bruteForceStops.map(stop=>stop.stop_id).sort().join("|"),"Viewport filtering should remove out-of-bounds index candidates");

  const updateMapMedianMs = measure(index => {
    context.vehicles = context.vehicles.map((vehicle, vehicleIndex) => ({
      ...vehicle,
      latitude: vehicle.latitude + (vehicleIndex % 2 ? 0.000002 : -0.000002)
    }));
    context.updateMap();
  });
  const vehicleMarker = Object.values(context.markers)[0];
  vehicleMarker._events.click();
  assert.equal(counters.selectedVehicles, 1, "Vehicle marker click should retain selection behavior");
  harness.setZoom(19);
  context.updateVehicleViewport();
  const vehiclesInsideMaxZoom = Object.values(context.markers).filter(marker => harness.mapLayers.has(marker)).length;
  assert.ok(vehiclesInsideMaxZoom < VEHICLE_COUNT, "Vehicle markers outside the padded viewport should be culled");
  harness.setZoom(12);
  context.updateVehicleViewport();
  assert.equal(Object.values(context.markers).filter(marker => harness.mapLayers.has(marker)).length, VEHICLE_COUNT);

  context.gtfs.stops = makeStops(STOP_COUNT);
  harness.stopLayer.clearLayers();
  context.stopLayer = null;
  context.stopMarkers.clear();
  context.stopClusterMarkers.clear();
  context.stopSpatialIndex = null;
  context.stopSpatialIndexSource = null;
  harness.setZoom(12);
  const stopClusterMedianMs = measure(() => context.renderStopMarkers());
  harness.setZoom(19);
  const maxZoomStopMedianMs = measure(() => context.renderStopMarkers());
  const medians=[updateMapMedianMs,stopClusterMedianMs,maxZoomStopMedianMs,vehicleListMedianMs];
  assert.ok(medians.every(value=>value<1000/30),"Map rendering medians should fit within the 30 FPS frame budget");

  const result = {
    iterations: ITERATIONS,
    warmupRuns: WARMUP_RUNS,
    fixture: {
      vehicles: VEHICLE_COUNT,
      stops: STOP_COUNT,
      stopData: "deterministic synthetic Gdańsk-area coordinates"
    },
    medianMilliseconds: {
      updateMap: updateMapMedianMs,
      renderStopClustersZoom12: stopClusterMedianMs,
      renderStopClustersMaxZoom: maxZoomStopMedianMs,
      renderVehicleList: vehicleListMedianMs
    },
    frameBudgetMilliseconds: {
      fps60: 1000 / 60,
      fps30: 1000 / 30
    },
    underFrameBudget: {
      fps60: Object.fromEntries([
        ["updateMap",updateMapMedianMs],
        ["renderStopClustersZoom12",stopClusterMedianMs],
        ["renderStopClustersMaxZoom",maxZoomStopMedianMs],
        ["renderVehicleList",vehicleListMedianMs]
      ].map(([name,value])=>[name,value<1000/60])),
      fps30: Object.fromEntries([
        ["updateMap",updateMapMedianMs],
        ["renderStopClustersZoom12",stopClusterMedianMs],
        ["renderStopClustersMaxZoom",maxZoomStopMedianMs],
        ["renderVehicleList",vehicleListMedianMs]
      ].map(([name,value])=>[name,value<1000/30]))
    },
    operations: counters
  };
  console.log(JSON.stringify(result, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
