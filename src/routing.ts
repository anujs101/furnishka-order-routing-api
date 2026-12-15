import { depots, type Blocker, type Driver, type Order, type RoutingResult, type Truck } from './models.ts'

type Point = readonly [number, number]

export function haversine([lat1, lon1]: Point, [lat2, lon2]: Point) {
  const rad = Math.PI / 180
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)))
}

type Candidate = {
  driver: Driver
  truck: Truck
  distance_km: number
  estimated_hours: number
  unused: number
  utilization: number
}

function rank(order: Order, a: Candidate, b: Candidate) {
  const rating = b.driver.rating - a.driver.rating
  return (order.priority === 'express' ? rating : 0) ||
    a.unused - b.unused ||
    b.utilization - a.utilization ||
    a.estimated_hours - b.estimated_hours ||
    rating ||
    a.driver.driver_id.localeCompare(b.driver.driver_id, 'en') ||
    a.truck.truck_id.localeCompare(b.truck.truck_id, 'en')
}

function atDepot(order: Order, drivers: Driver[], trucks: Truck[], distance: number): Candidate[] | Blocker {
  const hours = distance / 40 + 0.5
  if (!drivers.length || !trucks.length) {
    return { rule: 'DEPOT', message: 'No driver and truck share this depot.' }
  }
  let fleet = trucks.filter(t => t.status === 'available' && t.available)
  let staff = drivers.filter(d => d.on_duty && d.available)
  if (!fleet.length) return { rule: 'AVAILABILITY', message: 'No free, operational truck.' }
  if (!staff.length) return { rule: 'AVAILABILITY', message: 'No free, on-duty driver.' }

  const maxWeight = Math.max(...fleet.map(t => t.capacity_kg))
  if (order.weight_kg > maxWeight) {
    return { rule: 'CAPACITY', message: `Load is ${order.weight_kg} kg. Available trucks carry at most ${maxWeight} kg.` }
  }
  fleet = fleet.filter(t => t.capacity_kg >= order.weight_kg)
  const maxVolume = Math.max(...fleet.map(t => t.capacity_m3))
  fleet = fleet.filter(t => t.capacity_m3 >= order.volume_m3)
  if (!fleet.length) {
    return { rule: 'CAPACITY', message: `Load is ${order.volume_m3} m³. Trucks fitting the weight hold at most ${maxVolume} m³.` }
  }
  if (order.temp_controlled) {
    fleet = fleet.filter(t => t.refrigerated)
    if (!fleet.length) return { rule: 'REFRIGERATION', message: 'No refrigerated truck fits this load.' }
  }
  if (order.hazmat) {
    fleet = fleet.filter(t => t.hazmat_approved)
    staff = staff.filter(d => d.hazmat_certified)
    if (!fleet.length) return { rule: 'HAZMAT_TRUCK', message: 'No suitable truck has hazmat approval.' }
    if (!staff.length) return { rule: 'HAZMAT_DRIVER', message: 'No available driver has hazmat certification.' }
  }

  const candidates: Candidate[] = []
  let remaining = -Infinity
  for (const truck of fleet) {
    const heavy = truck.gvw_kg > 7500
    for (const driver of staff) {
      if (heavy && driver.licence_class !== 'HMV') continue
      remaining = Math.max(remaining, 9 - driver.hours_driven_today)
      if (driver.hours_driven_today + hours > 9) continue
      const unused = Number(truck.refrigerated && !order.temp_controlled) +
        Number(truck.hazmat_approved && !order.hazmat) +
        Number(driver.hazmat_certified && !order.hazmat) +
        Number(driver.licence_class === 'HMV' && !heavy)
      const utilization = (order.weight_kg / truck.capacity_kg + order.volume_m3 / truck.capacity_m3) / 2
      candidates.push({ driver, truck, distance_km: distance, estimated_hours: hours, unused, utilization })
    }
  }
  if (remaining === -Infinity) return { rule: 'LICENCE', message: 'The suitable trucks require an HMV driver.' }
  if (!candidates.length) {
    const left = Math.max(0, remaining)
    const message = hours.toFixed(2) === left.toFixed(2)
      ? 'Trip exceeds the nine-hour driving limit by less than a minute.'
      : `Trip needs ${hours.toFixed(2)} h. Eligible drivers have at most ${left.toFixed(2)} h left.`
    return { rule: 'HOURS', message }
  }
  return candidates
}

export function route(order: Order, drivers: Driver[], trucks: Truck[]): RoutingResult {
  const pickup: Point = [order.pickup_lat, order.pickup_lon]
  const delivery = haversine(pickup, [order.drop_lat, order.drop_lon])
  const candidates: Candidate[] = []
  const blockers: Blocker[] = []
  for (const [depot, location] of Object.entries(depots)) {
    const approach = haversine(location, pickup)
    if (approach > 100) continue
    const result = atDepot(order, drivers.filter(d => d.depot === depot),
      trucks.filter(t => t.depot === depot), approach + delivery)
    if (Array.isArray(result)) candidates.push(...result)
    else blockers.push({ rule: result.rule, message: `${depot}: ${result.message}` })
  }
  if (!candidates.length) {
    if (!blockers.length) blockers.push({ rule: 'DISTANCE', message: 'No depot is within 100 km of pickup.' })
    return { blockers }
  }
  candidates.sort((a, b) => rank(order, a, b))
  const { unused, utilization, ...best } = candidates[0]
  const choice = order.priority === 'express' ? 'Highest eligible express rating' : 'Fewest unused special capabilities'
  const reason = `${choice} at ${best.driver.depot}. Driver rating ${best.driver.rating}/5, ` +
    `${unused} unused capabilities, ${(utilization * 100).toFixed(1)}% average load utilization.`
  return { selection: { ...best, reason } }
}
