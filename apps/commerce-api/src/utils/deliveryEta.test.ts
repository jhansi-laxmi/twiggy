import assert from "node:assert/strict";
import {
  AVERAGE_DELIVERY_SPEED_KMH,
  DEFAULT_PREP_MINUTES,
  MAX_DELIVERABLE_DISTANCE_KM,
  computeDeliveryEstimate,
  estimateTravelMinutes,
  haversineDistanceKm,
  parseOptionalCoordinates,
  parseOptionalPositiveNumber
} from "./deliveryEta";

// 1. Coordinate validation (missing, partial, invalid, out of range, valid)
assert.deepEqual(parseOptionalCoordinates(undefined, undefined), { status: "missing" });
assert.deepEqual(parseOptionalCoordinates("", ""), { status: "missing" });
assert.equal(parseOptionalCoordinates(12.97, undefined).status, "invalid");
assert.equal(parseOptionalCoordinates(undefined, 77.59).status, "invalid");
assert.equal(parseOptionalCoordinates("abc", 77.59).status, "invalid");
assert.equal(parseOptionalCoordinates(91, 77.59).status, "invalid");
assert.equal(parseOptionalCoordinates(12.97, -181).status, "invalid");
assert.deepEqual(parseOptionalCoordinates("12.9716", "77.5946"), {
  status: "valid",
  coords: { lat: 12.9716, lng: 77.5946 }
});

// 2. Positive numeric constraint validation
assert.deepEqual(parseOptionalPositiveNumber(undefined, "max_distance_km"), { status: "missing" });
assert.equal(parseOptionalPositiveNumber("-5", "max_distance_km").status, "invalid");
assert.equal(parseOptionalPositiveNumber("0", "max_eta_minutes").status, "invalid");
assert.equal(parseOptionalPositiveNumber("fast", "max_eta_minutes").status, "invalid");
assert.deepEqual(parseOptionalPositiveNumber("15", "max_distance_km"), { status: "valid", value: 15 });

// 3. Haversine distance
assert.equal(
  haversineDistanceKm({ lat: 12.9716, lng: 77.5946 }, { lat: 12.9716, lng: 77.5946 }),
  0
);
const dist = haversineDistanceKm(
  { lat: 12.9716, lng: 77.5946 }, // MG Road, Bengaluru
  { lat: 13.04221, lng: 77.61355 } // R001 Chaat Hub 1
);
assert.ok(dist > 7.5 && dist < 8.6, `Expected ~8.1 km, got ${dist}`);

// 4. Travel time @ 25 km/h
assert.equal(AVERAGE_DELIVERY_SPEED_KMH, 25);
assert.equal(estimateTravelMinutes(0), 0);
assert.equal(estimateTravelMinutes(0.2), 1);
assert.equal(estimateTravelMinutes(2.5), 6);
assert.equal(estimateTravelMinutes(5), 12);
assert.equal(estimateTravelMinutes(10), 24);
assert.equal(estimateTravelMinutes(15), 36);

// 5. Full estimate calculation (prep + travel)
const est = computeDeliveryEstimate({
  restaurantLat: 13.04221,
  restaurantLng: 77.61355,
  customerCoords: { lat: 12.9716, lng: 77.5946 },
  prepMinutes: 10
});
assert.ok(est);
assert.equal(est.delivery_available, true);
assert.equal(est.prep_minutes, 10);
assert.ok(typeof est.travel_minutes === "number");
assert.equal(est.estimated_eta_minutes, est.prep_minutes + est.travel_minutes);
assert.equal(est.delivery_speed_kmh, 25);

// Default prep minutes when dish prep_minutes missing
const restEst = computeDeliveryEstimate({
  restaurantLat: 13.04221,
  restaurantLng: 77.61355,
  customerCoords: { lat: 12.9716, lng: 77.5946 }
});
assert.ok(restEst);
assert.equal(restEst.prep_minutes, DEFAULT_PREP_MINUTES);

// 6. Missing or invalid customer/restaurant coordinates return null (never fabricate!)
assert.equal(
  computeDeliveryEstimate({
    restaurantLat: 13.04221,
    restaurantLng: 77.61355,
    customerCoords: null,
    prepMinutes: 10
  }),
  null
);
assert.equal(
  computeDeliveryEstimate({
    restaurantLat: Number.NaN,
    restaurantLng: 77.61355,
    customerCoords: { lat: 12.9716, lng: 77.5946 },
    prepMinutes: 10
  }),
  null
);

// 7. Same-city delivery (Hyderabad customer -> Hyderabad restaurant R004)
const sameCityHyd = computeDeliveryEstimate({
  restaurantLat: 17.33595,
  restaurantLng: 78.45687,
  customerCoords: { lat: 17.385, lng: 78.4867 },
  prepMinutes: 10
});
assert.ok(sameCityHyd);
assert.equal(sameCityHyd.delivery_available, true);
assert.ok(sameCityHyd.distance_km > 0 && sameCityHyd.distance_km < 15);
assert.ok(
  typeof sameCityHyd.travel_minutes === "number" &&
    typeof sameCityHyd.estimated_eta_minutes === "number" &&
    sameCityHyd.estimated_eta_minutes < 60
);

// 8. Different-city delivery (e.g., ~812 km or Bengaluru -> Hyderabad) MUST NOT produce a misleading ETA!
const crossCityFar = computeDeliveryEstimate({
  restaurantLat: 17.33595,
  restaurantLng: 78.45687,
  customerCoords: { lat: 10.2, lng: 76.9 }, // ~812 km away
  prepMinutes: 10
});
assert.ok(crossCityFar);
assert.equal(crossCityFar.delivery_available, false);
assert.ok(crossCityFar.distance_km > MAX_DELIVERABLE_DISTANCE_KM);
assert.equal(crossCityFar.travel_minutes, null);
assert.equal(crossCityFar.estimated_eta_minutes, null);
assert.match(crossCityFar.eta_unavailable_reason || "", /local delivery range/i);

const crossCityBlrToHyd = computeDeliveryEstimate({
  restaurantLat: 17.33595,
  restaurantLng: 78.45687,
  customerCoords: { lat: 12.9716, lng: 77.5946 }, // Bengaluru
  prepMinutes: 10
});
assert.ok(crossCityBlrToHyd);
assert.equal(crossCityBlrToHyd.delivery_available, false);
assert.equal(crossCityBlrToHyd.travel_minutes, null);
assert.equal(crossCityBlrToHyd.estimated_eta_minutes, null);

console.log(
  `PASS: commerce-api deliveryEta tests (same-city Hyd dist=${sameCityHyd.distance_km} km ETA=${sameCityHyd.estimated_eta_minutes} min; cross-city dist=${crossCityFar.distance_km} km delivery_available=false ETA=null).`
);
