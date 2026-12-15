# Furnishka Order Routing API

A dispatcher sends a shipment to this local HTTP service. It reserves one eligible driver and truck, explains the choice, or identifies what blocked dispatch. See the [assignment](ASSIGNMENT.md) and [data dictionary](docs/DATA_DICTIONARY.md).

## Run

Use Node.js 24.6 or later and npm. Run from the repository root. Node runs the TypeScript files directly.

```sh
npm ci
npm start
```

Run the full test suite with `npm test`. Run `npm run typecheck` for the static checks.

Use `npm run dev` for watch mode. The server listens on `127.0.0.1:3000`. Set `PORT` or `DB_PATH` to override the port or the default `runtime/routing.db`. Use a fresh database path for a repeatable demo. Tests use isolated databases.

## Try all nine endpoints

Run these commands in another terminal with curl 7.82 or later. They book a delivery, retry it, book an express delivery in a batch, then cancel the first and complete the second.

```sh
base=http://127.0.0.1:3000
curl -sS "$base/health"
curl -sS "$base/drivers?available=true"
curl -sS "$base/trucks?available=true"

order='{"order_id":"A","customer":"Store 1","pickup_lat":28.61,"pickup_lon":77.21,"drop_lat":28.70,"drop_lon":77.1,"weight_kg":300,"volume_m3":1.5,"temp_controlled":false,"hazmat":false,"priority":"standard"}'
express='{"order_id":"B","customer":"Store 2","pickup_lat":19.07,"pickup_lon":72.88,"drop_lat":19.20,"drop_lon":72.90,"weight_kg":500,"volume_m3":2,"temp_controlled":true,"hazmat":false,"priority":"express"}'

curl -sS --json "$order" "$base/orders/route"
```

On a fresh fleet, order A returns **201 Created**. The response excerpt below shows the dispatch decision. A 300 kg, 1.5 m³ standard shipment fits Delhi’s mini truck T001, leaving refrigerated and hazmat-approved trucks free for other orders.

```json
{
  "order_id": "A",
  "driver": { "driver_id": "D005" },
  "truck": { "truck_id": "T001" },
  "distance_km": 15.12,
  "estimated_hours": 0.88,
  "reason": "Fewest unused special capabilities at DEL. Driver rating 4.3/5, 0 unused capabilities, 38.8% average load utilization."
}
```

Continue in the same shell. The batch returns entries for A (200, existing booking) and B (201, new booking) in input order.

```sh
curl -sS --json "[$order,$express]" "$base/orders/route-batch"
curl -sS "$base/assignments"
curl -sS "$base/assignments/A"
curl -sS -X DELETE "$base/assignments/A"
curl -sS -X POST "$base/assignments/B/complete"
```

- Send all order fields using JSON numbers and booleans. IDs and customer names are trimmed. IDs must be nonempty, well-formed Unicode and fit Fastify's 100-character path parameter limit. The path segments `.` and `..` are invalid. URL-encode IDs for lookup.
- Omit `available` or use `false` for the full fleet. Availability means on duty or operational, with no active booking. Trip-specific checks happen during routing.
- Assignment details show current resource availability and driver hours alongside the distance, duration and reason recorded at booking.

Errors include `error.code`, `error.message` and, where applicable, `error.details`.

| Status | Meaning |
|---|---|
| 400 | Malformed request, invalid fields or invalid filter |
| 404 | Unknown assignment |
| 409 | Conflicting order data or terminal state |
| 422 | Valid shipment with no eligible pair. Details identify the first blocking rule at each nearby depot, or a pickup outside all service areas. |
| 503 | SQLite write contention timed out. Retry the same request. |
| 500 | Unexpected failure. Internal details go to the server log. |

## Dispatch policy

[Fastify handlers](src/app.ts) call the [assignment service](src/assignments.ts). The [routing engine](src/routing.ts) is a pure function of the validated order and fleet. [SQLite](src/db.ts) stores state. The [CSV reader](src/csv.ts) and API share [Zod schemas](src/models.ts).

1. Consider depots within 100 km of pickup. Both resources must be at that depot, free and operational.
2. Require sufficient weight and volume capacity, refrigeration for cold loads, and both truck approval and driver certification for hazmat. Gross vehicle weight **above** 7,500 kg requires HMV.
3. Add the two haversine legs (depot to pickup and pickup to drop, Earth radius 6,371 km). The trip takes `distance_km / 40 + 0.5` hours. Reject totals above nine hours including prior driving. Only response metrics are rounded to two decimals.

Rank eligible pairs in the following order. Each step breaks ties from the preceding step.

1. For express orders, prefer the highest-rated driver.
2. Prefer fewer unused specialist capabilities. Count refrigeration, truck hazmat approval, driver hazmat certification and an HMV licence on a light truck separately.
3. Prefer the tightest fit by averaging the fractions of weight and volume capacity used. For A, T001 uses 300/750 kg and 1.5/4 m³, or 38.8% on average.
4. Prefer the shorter trip, then the higher driver rating. Resolve remaining ties by ascending driver ID, then truck ID.

## Booking behavior

| Situation | What happens |
|---|---|
| Retry the same order | An existing assignment returns 200 in its current state. If the previous attempt was unroutable, the service checks the fleet again and returns 201 if it can now book, or 422 if it still cannot. |
| Reuse an ID with different data | The first valid payload claims the ID, even for an unroutable order. A different valid payload returns 409. |
| Two requests compete for a resource | SQLite acquires the write lock with `BEGIN IMMEDIATE` before reading availability. Selection and reservation commit together. Partial unique indexes allow one active assignment per driver and per truck. A five-second lock timeout returns 503. |
| Submit a batch | A stored payload takes precedence. For a new ID, the first valid input claims it before priority sorting. Express orders book first so they have first choice of resources. Ties follow input order. Each booking commits separately. The response returns one `{statusCode, body}` per item in input order. |
| Cancel or complete | Both actions free the pair. Completion adds the unrounded trip hours exactly once. Repeating the same action returns 200. Switching between terminal states returns 409. A new dispatch requires a new order ID. |
| Restart | First startup imports both fleet CSVs in one transaction. Invalid fields, malformed files or duplicate IDs abort the import with diagnostics. Later starts use the saved fleet, hours, order payloads and assignments. |

## Supplied data and limits

All 30 drivers and 32 trucks have unique IDs. Two drivers are off duty and two trucks are in maintenance. Six drivers already have 8.5 hours. The 30 sample order rows are test inputs only.

| Sample | Finding against a fresh fleet |
|---|---|
| O0001 | Two different shipments share an ID. The later one conflicts. |
| O0020 and O0026 | 39.7 m³ exceeds 38 m³ and 9,000 kg exceeds 7,000 kg, respectively. |
| O0027 | 422 `UNROUTABLE`. Mumbai has a suitable truck but lacks a hazmat-certified driver. |
| O0028 | 400 `INVALID_ORDER`. Both weight and volume must be positive. |
| O0029 | The trip needs about 31.88 hours. |

The complete batch on a fresh fleet produces 16 bookings, 12 unroutable results, one invalid row and one conflict. Earlier bookings consume resources that would otherwise serve later rows.

## Assumptions and next steps

The model covers one operating day. Drivers and trucks keep their home depot, and trip estimates cover travel to pickup, delivery and handling. Driver hours persist across restarts and accumulate on completion.

With more time, I would ask dispatchers when a driver’s hours reset and where the pair becomes available after delivery. Those answers determine how many hours and which starting location to use for the next order.
