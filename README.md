# Furnishka Order Routing API

A dispatcher sends a shipment to this local HTTP service. It reserves one eligible driver and truck, explains the choice, or identifies what blocked dispatch. See the [assignment](ASSIGNMENT.md) and [data dictionary](docs/DATA_DICTIONARY.md).

## Run

Use Node.js 24.6 or later and npm. Run from the repository root. Node runs the TypeScript files directly.

```sh
npm ci
npm run typecheck
npm test
npm start
```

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
curl -sS --json "[$order,$express]" "$base/orders/route-batch"
curl -sS "$base/assignments"
curl -sS "$base/assignments/A"
curl -sS -X DELETE "$base/assignments/A"
curl -sS -X POST "$base/assignments/B/complete"
```

- Send all order fields using JSON numbers and booleans. IDs and customer names are trimmed. IDs must be nonempty, well-formed Unicode and fit Fastify's 100-character path parameter limit. The path segments `.` and `..` are invalid. URL-encode IDs for lookup.
- Omit `available` or use `false` for the full fleet. Availability means on duty or operational, with no active booking. Trip-specific checks happen during routing.
- A new assignment returns **201** with the order ID, status, driver, truck, total distance in kilometres, estimated hours and reason. Reads, retries and successful transitions return **200**. Assignment details show current resource availability and hours. Trip metrics and the reason are retained from booking.
- A nonempty batch returns **200** with one `{statusCode, body}` per input in original order. Express orders run first, preserving order within each priority. Each booking commits separately. A malformed or unserviceable item does not undo another booking.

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

Among eligible pairs, express orders get the highest driver rating first. Then prefer fewer unused capabilities, counting refrigeration, truck hazmat approval, driver hazmat certification and HMV on a light truck separately. This keeps specialists available for harder jobs. Maximize the average of weight and volume utilization to avoid wasting capacity. Break remaining ties by shorter trip, higher rating, then ascending driver and truck IDs. This is a greedy choice per order. It does not optimize the whole batch.

## Persistence and retries

The first startup imports both fleet CSVs in one transaction. Invalid fields, duplicate IDs or malformed files abort initialization with diagnostics. Only literal CSV `true` and `false` become booleans. A committed initialization marker prevents reimport. Restarts retain reservations, terminal states, order payloads and driver hours.

- Each booking uses a synchronous better-sqlite3 `BEGIN IMMEDIATE` transaction. SQLite acquires the write lock before the ID check and fleet read. Selection and insertion share that transaction. Partial unique indexes independently prevent two active bookings for either resource. The busy timeout is five seconds.
- The first valid payload claims its ID, even if unroutable. A stored payload takes precedence over the first valid batch occurrence, which takes precedence over priority sorting. A changed payload conflicts. An equivalent retry returns the existing assignment or tries again if no assignment was possible. Invalid inputs reserve nothing.
- `ACTIVE` can become `CANCELLED` or `COMPLETED`. Both free the pair. Only completion adds the unrounded hours in the same transaction. Repeating the same action is safe. The opposite action conflicts. Terminal assignments stay terminal on retry. A new dispatch needs a new ID.

## Supplied data and limits

All 30 drivers and 32 trucks have unique IDs. Two drivers are off duty and two trucks are in maintenance. Six drivers already have 8.5 hours. The 30 sample order rows are test inputs only.

| Sample | Finding against a fresh fleet |
|---|---|
| O0001 | Two different shipments share an ID. The later one conflicts. |
| O0020 and O0026 | 39.7 m³ exceeds 38 m³ and 9,000 kg exceeds 7,000 kg, respectively. |
| O0027 | Mumbai has a suitable truck but no hazmat-certified driver. |
| O0028 | Zero weight and volume are invalid. |
| O0029 | The trip needs about 31.88 hours. |

The complete batch on a fresh fleet produces 16 bookings, 12 unroutable results, one invalid row and one conflict. Earlier bookings consume resources that would otherwise serve later rows.

The model assumes one operating day and fixed home depots. No automatic hour reset, relocation or return leg is applied. SQLite serializes writers and synchronous queries can block this small server. With more time, I would first clarify shift boundaries and post-delivery locations with dispatchers, then measure contention before changing storage.
