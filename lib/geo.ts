// Shared coordinate helpers. The globe is a sphere of radius 1 (= EARTH_RADIUS_KM).
// Convention matches three.js SphereGeometry with an equirectangular texture and no rotation:
// +Y is the north pole, longitude 0 points along +X, longitude 90°E points along -Z.

export const EARTH_RADIUS_KM = 6371
const DEG = Math.PI / 180

export interface Vec3Like {
  x: number
  y: number
  z: number
}

/** Position in globe units for a latitude, longitude (degrees) and height above the surface (km). */
export function geoToVec3<T extends Vec3Like>(latDeg: number, lonDeg: number, altKm: number, out: T): T {
  const r = 1 + altKm / EARTH_RADIUS_KM
  const lat = latDeg * DEG
  const lon = lonDeg * DEG
  out.x = r * Math.cos(lat) * Math.cos(lon)
  out.y = r * Math.sin(lat)
  out.z = -r * Math.cos(lat) * Math.sin(lon)
  return out
}

/** Inverse of geoToVec3. */
export function vec3ToGeo(v: Vec3Like): { lat: number; lon: number; altKm: number } {
  const r = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
  return {
    lat: Math.asin(v.y / r) / DEG,
    lon: Math.atan2(-v.z, v.x) / DEG,
    altKm: (r - 1) * EARTH_RADIUS_KM,
  }
}

/** Earth-centred, Earth-fixed coordinates in km (x through lat 0 lon 0, z through the north pole) to globe units. */
export function ecefKmToVec3<T extends Vec3Like>(xKm: number, yKm: number, zKm: number, out: T): T {
  out.x = xKm / EARTH_RADIUS_KM
  out.y = zKm / EARTH_RADIUS_KM
  out.z = -yKm / EARTH_RADIUS_KM
  return out
}

/** Great-circle distance in km. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG
  const dLon = (lon2 - lon1) * DEG
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)))
}

/** Move from a point along a heading (degrees clockwise from north) by a distance in km. */
export function advance(latDeg: number, lonDeg: number, headingDeg: number, distanceKm: number): { lat: number; lon: number } {
  const d = distanceKm / EARTH_RADIUS_KM
  const lat1 = latDeg * DEG
  const lon1 = lonDeg * DEG
  const h = headingDeg * DEG
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(h))
  const lon2 = lon1 + Math.atan2(Math.sin(h) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2))
  return { lat: lat2 / DEG, lon: ((lon2 / DEG + 540) % 360) - 180 }
}
